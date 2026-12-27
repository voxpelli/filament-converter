# Windows PowerShell, on a fresh interactive runner. Never reuse a real profile.
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
# Packaged vendor presets have long filenames. Leave room under MAX_PATH.
$parent = if ($env:RUNNER_TEMP) { $env:RUNNER_TEMP } else { [IO.Path]::GetTempPath() }
$root = Join-Path $parent ([IO.Path]::GetRandomFileName())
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
    New-Item -ItemType Directory -Path $folder | Out-Null
    tar.exe -xf $archive -C $folder
    if ($LASTEXITCODE -ne 0) { throw "Cannot unpack $archive" }
    $name = if ($Version -eq '2.9.8') { 'prusa-slicer.exe' } else { 'PrusaSlicer.exe' }
    $launchers = @(Get-ChildItem $folder -Recurse -File -Filter $name)
    if ($launchers.Count -ne 1) { throw "Expected one $name in $folder" }
    Write-Host "Verified PrusaSlicer $Version ($Digest). Using $name"
    return $launchers[0].FullName
}

function Get-Download([string] $Name, [string] $Extension = 'ini') {
    $files = @(Get-ChildItem test-results -Recurse -File -Filter "$Name.$Extension")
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
    delegate bool Callback(IntPtr window, IntPtr param);
    [DllImport("user32.dll")] static extern bool EnumWindows(Callback callback, IntPtr data);
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr window, out int pid);
    [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr window);
    public static IntPtr[] Windows(int processId) {
        var result = new System.Collections.Generic.List<IntPtr>();
        EnumWindows((window, param) => {
            int pid;
            GetWindowThreadProcessId(window, out pid);
            if (pid == processId && IsWindowVisible(window)) result.Add(window);
            return true;
        }, IntPtr.Zero);
        return result.ToArray();
    }
    [DllImport("user32.dll")] static extern bool EnumChildWindows(IntPtr parent, Callback callback, IntPtr param);
    [DllImport("user32.dll")] static extern int GetDlgCtrlID(IntPtr child);
    [DllImport("user32.dll")] static extern IntPtr GetParent(IntPtr child);
    [DllImport("user32.dll", CharSet=CharSet.Unicode)]
    static extern int GetClassName(IntPtr child, StringBuilder name, int max);
    [DllImport("user32.dll", CharSet=CharSet.Unicode)]
    static extern IntPtr SendMessage(IntPtr control, uint message, IntPtr unused, string value);
    public static bool SelectFile(IntPtr dialog, string file) {
        // Windows file dialogs use edt1 (0x480) or the editable cmb13 (0x47c).
        IntPtr edit = IntPtr.Zero;
        EnumChildWindows(dialog, (child, data) => {
            var name = new StringBuilder(128);
            GetClassName(child, name, name.Capacity);
            if (name.ToString() != "Edit" || !IsWindowVisible(child)) return true;
            for (var c = child; c != IntPtr.Zero && c != dialog; c = GetParent(c)) {
                int id = GetDlgCtrlID(c);
                if (id == 0x480 || id == 0x47c) {
                    edit = child;
                    return false;
                }
            }
            return true;
        }, IntPtr.Zero);
        if (edit == IntPtr.Zero) return false;
        // WM_SETTEXT, then the dialog's Open command (IDOK).
        if (SendMessage(edit, 0x000c, IntPtr.Zero, file) == IntPtr.Zero) return false;
        return PostMessage(dialog, 0x0111, new IntPtr(1), IntPtr.Zero);
    }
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
    # The common file dialog can be owned by the main frame and absent
    # from the direct children of the UI Automation desktop element.
    foreach ($handle in [SlicerMenu]::Windows($App.Id)) {
        try { [Windows.Automation.AutomationElement]::FromHandle($handle) }
        catch [Windows.Automation.ElementNotAvailableException] { continue }
    }
}

function Open-Bundle($App, [string] $File) {
    $nextRequest = [DateTime]::UtcNow.AddSeconds(5)
    $lastWindows = ''
    $limit = [DateTime]::UtcNow.AddSeconds(45)
    while ([DateTime]::UtcNow -lt $limit) {
        Start-Sleep -Milliseconds 400
        $windows = @(Get-SlicerWindows $App)
        $titles = ($windows | ForEach-Object { $_.Current.Name }) -join ', '
        if ($titles -ne $lastWindows) { Write-Host "Slicer windows: $titles"; $lastWindows = $titles }
        foreach ($window in $windows) {
            if ([DateTime]::UtcNow -gt $nextRequest -and $window.Current.IsEnabled -and
                [SlicerMenu]::OpenBundle([IntPtr] $window.Current.NativeWindowHandle)) {
                Write-Host 'Invoked File > Import > Import Config Bundle'
                $nextRequest = [DateTime]::UtcNow.AddSeconds(10)
            }
            if ($window.Current.Name -notlike 'Select configuration to load*' -and
                $window.Current.Name -ne 'Open') { continue }
            if (-not [SlicerMenu]::SelectFile([IntPtr] $window.Current.NativeWindowHandle, $File)) {
                continue
            }
            Write-Host "Submitted $File"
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
        # Same preference as dismissing the first-run system info prompt.
        'version_system_info_sent = 2.9.8', 'show_hints = 0',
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
    $info = [Diagnostics.ProcessStartInfo]::new()
    $info.FileName = $cli
    $info.WorkingDirectory = Split-Path -Parent $cli
    $info.Arguments = '--datadir "{0}" --load "{1}" --save "{2}"' -f $data, $File, $output
    $info.UseShellExecute = $false
    $info.RedirectStandardError = $true
    $info.RedirectStandardOutput = $true
    $app = [Diagnostics.Process]::Start($info)
    $stderr = $app.StandardError.ReadToEndAsync()
    $stdout = $app.StandardOutput.ReadToEndAsync()
    if (!$app.WaitForExit(60000)) { $app.Kill(); throw 'Beta CLI timed out' }
    $log = $stderr.Result + [Environment]::NewLine + $stdout.Result
    Write-Host "3.0.0-beta1 --load exit $($app.ExitCode): $log"
    # A missing file, broken executable or a generic nonzero exit is not evidence.
    if ($app.ExitCode -ne 1 -or (Test-Path $output) -or !$log.Contains($File) -or
        $log -notmatch 'Error while reading config file' -or $log -notmatch 'json\.exception\.parse_error') {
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
        $yaml = Get-Download 'native' 'yaml'
        $zip = Get-Download 'native' 'zip'
        node ./test/prusaslicer/verify.js $beta $root $yaml $zip
        if ($LASTEXITCODE -ne 0) { throw 'Native preset verification failed' }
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
