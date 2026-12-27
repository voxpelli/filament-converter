# Windows PowerShell, on a fresh interactive runner. Never reuse a real profile.
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
$root = Join-Path ([IO.Path]::GetTempPath()) ('filament-check-' + [guid]::NewGuid())
New-Item -ItemType Directory -Path $root | Out-Null

function Get-Release([string] $Version, [string] $Digest) {
    $archive = Join-Path $root "$Version.zip"
    $folder = Join-Path $root $Version
    $url = "https://github.com/prusa3d/PrusaSlicer/releases/download/version_$Version/PrusaSlicer-$Version.zip"
    Write-Host "Downloading $url"
    curl.exe --fail --location --retry 3 --silent --show-error --output $archive $url
    if ($LASTEXITCODE -ne 0 -or (Get-FileHash $archive -Algorithm SHA256).Hash -ne $Digest) {
        throw "Release download or SHA-256 mismatch for $Version"
    }
    Expand-Archive -LiteralPath $archive -DestinationPath $folder
    $programs = @(Get-ChildItem $folder -Recurse -File -Filter '*.exe')
    Write-Host "Verified PrusaSlicer $Version ($Digest). Executables: $($programs.Name -join ', ')"
    $names = if ($Version -eq '2.9.8') {
        @('prusa-slicer.exe', 'PrusaSlicer.exe')
    } else {
        @('prusa-slicer-console.exe', 'slic3r-app-launcher.exe', 'PrusaSlicer-console.exe',
          'PrusaSlicer.exe', 'prusa-slicer.exe', 'PrusaSlicer3.exe', 'prusa-slicer3.exe')
    }
    foreach ($name in $names) {
        $matchesByName = @($programs | Where-Object { $_.Name -eq $name })
        if ($matchesByName.Count -eq 1) {
            Write-Host "Using $name"
            return $matchesByName[0].FullName
        }
    }
    throw "No unique launcher for $Version"
}

function Get-Download([string] $Name) {
    $files = @(Get-ChildItem test-results -Recurse -File -Filter "$Name.ini")
    if ($files.Count -ne 1) { throw "Expected one browser download for $Name" }
    return $files[0].FullName
}

# Native wxWidgets menu IDs vary at runtime. Select by label, never by position.
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
Add-Type @'
using System;
using System.Text;
using System.Runtime.InteropServices;
public static class SlicerMenu {
    [DllImport("user32.dll")] static extern IntPtr GetMenu(IntPtr window);
    [DllImport("user32.dll")] static extern IntPtr GetSubMenu(IntPtr menu, int index);
    [DllImport("user32.dll")] static extern int GetMenuItemCount(IntPtr menu);
    [DllImport("user32.dll")] static extern int GetMenuItemID(IntPtr menu, int index);
    [DllImport("user32.dll", CharSet=CharSet.Unicode)]
    static extern int GetMenuString(IntPtr menu, int index, StringBuilder label, int size, uint flags);
    [DllImport("user32.dll")] static extern bool PostMessage(IntPtr window, uint message, IntPtr command, IntPtr data);
    static int Find(IntPtr menu) {
        for (int i=0; i<GetMenuItemCount(menu); i++) {
            var label = new StringBuilder(256);
            GetMenuString(menu, i, label, label.Capacity, 0x400);
            if (label.ToString().Replace("&","").StartsWith("Import Config Bundle", StringComparison.OrdinalIgnoreCase))
                return GetMenuItemID(menu, i);
            var child = GetSubMenu(menu, i);
            if (child != IntPtr.Zero) {
                int id = Find(child);
                if (id != -1) return id;
            }
        }
        return -1;
    }
    public static bool OpenBundle(IntPtr window) {
        var menu = GetMenu(window);
        if (menu == IntPtr.Zero) return false;
        int id = Find(menu);
        return id != -1 && PostMessage(window, 0x111, new IntPtr(id), IntPtr.Zero);
    }
}
'@

function Get-SlicerWindows($App) {
    if ($App.HasExited) { throw "PrusaSlicer exited early ($($App.ExitCode))" }
    $filter = [Windows.Automation.PropertyCondition]::new([Windows.Automation.AutomationElement]::ProcessIdProperty, $App.Id)
    [Windows.Automation.AutomationElement]::RootElement.FindAll([Windows.Automation.TreeScope]::Children, $filter)
}

function Open-Bundle($App, [string] $File) {
    $requested = $false
    $limit = [DateTime]::UtcNow.AddSeconds(70)
    while ([DateTime]::UtcNow -lt $limit) {
        Start-Sleep -Milliseconds 400
        $windows = @(Get-SlicerWindows $App)
        foreach ($window in $windows) {
            if (!$requested -and $window.Current.IsEnabled -and
                [SlicerMenu]::OpenBundle([IntPtr] $window.Current.NativeWindowHandle)) {
                Write-Host 'Invoked File > Import > Import Config Bundle'
                $requested = $true
            }
            if (!$requested -or $window.Current.Name -notlike 'Select configuration to load*') { continue }
            $edits = [Windows.Automation.PropertyCondition]::new(
                [Windows.Automation.AutomationElement]::ControlTypeProperty, [Windows.Automation.ControlType]::Edit)
            $boxes = $window.FindAll([Windows.Automation.TreeScope]::Descendants, $edits)
            $box = $boxes | Where-Object { $_.Current.Name -like 'File name*' } | Select-Object -First 1
            if (!$box) { continue }
            $box.GetCurrentPattern([Windows.Automation.ValuePattern]::Pattern).SetValue($File)
            $ok = [Windows.Automation.PropertyCondition]::new([Windows.Automation.AutomationElement]::AutomationIdProperty, '1')
            $button = $window.FindFirst([Windows.Automation.TreeScope]::Descendants, $ok)
            $button.GetCurrentPattern([Windows.Automation.InvokePattern]::Pattern).Invoke()
            return
        }
    }
    throw "No usable bundle picker. Windows: $(($windows | ForEach-Object { $_.Current.Name }) -join ', ')"
}

function Compare-Presets([string] $File, [System.IO.FileInfo[]] $Saved) {
    $expected = @{}
    $name = $null
    foreach ($line in Get-Content -LiteralPath $File -Encoding UTF8) {
        if ($line -match '^\[filament:([^\]]+)\]$') {
            $name = $Matches[1]
            if ($expected.ContainsKey($name)) { throw "Duplicate preset $name" }
            $expected[$name] = @{}
        } elseif ($line -match '^(\w+) = (.*)$') {
            $expected[$name][$Matches[1]] = $Matches[2]
        } elseif ($line.Trim() -and !$line.StartsWith(';')) {
            throw "Unexpected bundle line: $line"
        }
    }
    if ($expected.Count -ne $Saved.Count) { throw 'INI section count mismatch' }
    foreach ($preset in $Saved) {
        $name = $preset.BaseName
        if (!$expected.ContainsKey($name)) { throw "Unexpected preset $name" }
        $actual = @{}
        foreach ($line in Get-Content -LiteralPath $preset.FullName -Encoding UTF8) {
            if ($line -match '^(\w+) = (.*)$') { $actual[$Matches[1]] = $Matches[2].Trim('"') }
        }
        foreach ($key in $expected[$name].Keys) {
            $value = $expected[$name][$key]
            if (!$actual.ContainsKey($key) -or $actual[$key] -cne $value) {
                throw "$name / $key expected '$value', got '$($actual[$key])'"
            }
        }
        Write-Host "2.9.8 persisted $name, $($expected[$name].Count) fields verified, temperature $($actual.temperature), MVS $($actual.filament_max_volumetric_speed)"
    }
}

function Test-ClassicImport([string] $Executable, [string] $File, [int] $Count) {
    $data = Join-Path $root "classic-$Count"
    # Start with a printer but no filament files. This avoids the new-user wizard.
    New-Item -ItemType Directory -Path "$data\printer" -Force | Out-Null
    @(
        'version = 2.9.8', 'translation_language = en_US', 'version_check = 0',
        'preset_update = 0', 'show_splash_screen = 0', 'no_defaults = 0',
        '[presets]', 'printer = CI'
    ) | Set-Content "$data\PrusaSlicer.ini" -Encoding ASCII
    @('printer_technology = FFF', 'nozzle_diameter = 0.6') | Set-Content "$data\printer\CI.ini" -Encoding ASCII
    $app = Start-Process $Executable -ArgumentList @('--sw-renderer', '--datadir', ('"' + $data + '"')) -PassThru
    try {
        Open-Bundle $app $File
        $limit = [DateTime]::UtcNow.AddSeconds(30)
        do {
            Start-Sleep -Milliseconds 500
            $saved = @(Get-ChildItem $data -Recurse -File -Filter '*.ini' | Where-Object { $_.Directory.Name -eq 'filament' })
        } until ($saved.Count -ge $Count -or [DateTime]::UtcNow -ge $limit -or $app.HasExited)
        if ($saved.Count -ne $Count) {
            $titles = (Get-SlicerWindows $app | ForEach-Object { $_.Current.Name }) -join ', '
            throw "Expected $Count persisted presets, found $($saved.Count). Windows: $titles"
        }
        # Compare actual saved files, since successful command invocation alone
        # says nothing about whether PrusaSlicer retained the filament settings.
        Compare-Presets $File $saved
    } finally {
        if (!$app.HasExited) { $app.Kill(); $app.WaitForExit() }
    }
}

function Test-BetaFormat([string] $cli, [string] $File, [int] $Count) {
    $data = Join-Path $root "beta-$Count"
    New-Item -ItemType Directory -Path $data | Out-Null
    $output = Join-Path $data 'saved.json'
    $stderr = Join-Path $data 'stderr.txt'
    $argsList = @('--datadir', ('"' + $data + '"'), '--load', ('"' + $File + '"'), '--save', ('"' + $output + '"'))
    $app = Start-Process $cli -ArgumentList $argsList -PassThru -RedirectStandardError $stderr -RedirectStandardOutput "$data\stdout.txt"
    if (!$app.WaitForExit(60000)) { $app.Kill(); throw 'Beta CLI timed out' }
    $log = (Get-Content $stderr, "$data\stdout.txt" -Raw) -join [Environment]::NewLine
    Write-Host "3.0.0-beta1 --load exit $($app.ExitCode): $log"
    # A missing file, broken executable or a generic nonzero exit is not evidence.
    if ($app.ExitCode -eq 0 -or (Test-Path $output) -or $log -notmatch 'Error while reading config file' -or
        $log -notmatch 'parse_error|parse error|invalid literal|unexpected') {
        throw 'Unexpected beta format result. Recheck support before changing this expectation.'
    }
    Write-Host "::notice::PrusaSlicer 3.0.0-beta1 rejected the $Count-section INI at its JSON loader. This is a compatibility limitation."
}

try {
    $single = Get-Download 'single'
    $bundle = Get-Download 'bundle'
    $failures = @()
    try {
        $beta = Get-Release '3.0.0-beta1' 'bb47bde9d0faa53d1257d31032bea436358b912aa3813f2bff033eff44887c69'
        Test-BetaFormat $beta $single 1
        Test-BetaFormat $beta $bundle 6
    } catch {
        Write-Host "::error::Beta check failed: $_"
        $failures += $_
    }
    $classic = Get-Release '2.9.8' '225b91c988d06b0d6a41baf3bbe213dd6c0b6d4d3513f2f693d564207d080246'
    Test-ClassicImport $classic $single 1
    Test-ClassicImport $classic $bundle 6
    if ($failures.Count) { throw $failures[0] }
} finally {
    Remove-Item -LiteralPath $root -Recurse -Force
}
