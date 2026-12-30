# Filament Transcriber

[![neostandard javascript style](https://img.shields.io/badge/code_style-neostandard-7fffff?style=flat&labelColor=ff80ff)](https://github.com/neostandard/neostandard)
[![Types in JS](https://img.shields.io/badge/types_in_js-yes-brightgreen)](https://github.com/voxpelli/types-in-js)
[![Follow @voxpelli@mastodon.social](https://img.shields.io/mastodon/follow/109247025527949675?domain=https%3A%2F%2Fmastodon.social&style=social)](https://mastodon.social/@voxpelli)
[![Ask DeepWiki](https://deepwiki.com/badge.svg)](https://deepwiki.com/voxpelli/filament-converter)

Convert [Bambu Studio](https://wiki.bambulab.com/en/bambu-studio/export-filament) `.json` filament profiles into [PrusaSlicer](https://help.prusa3d.com/article/how-to-import-and-export-custom-profiles-in-prusaslicer_382766) 2.x INI bundles or experimental 3.x YAML presets. Conversion stays in your browser.

**https://voxpelli.github.io/filament-converter/**

## Features

- Drag-and-drop or browse for `.json` files
- Download a 2.x INI bundle, a 3.x YAML preset or a ZIP of individual 3.x presets
- Export for one or both printer targets simultaneously
- Preview converted settings before downloading
- Add and remove profiles incrementally
- Keyboard shortcut: `Cmd/Ctrl+O` to open file picker

Each file needs a non-empty `filament_type` (a string or the first entry in an array). If present, `type` must be `filament`. Export a complete profile first if your file only overrides settings inherited from another profile. The converter does not resolve inheritance.

Numeric settings must be finite, non-negative numbers or decimal strings. Density and flow ratio must be positive. Temperatures, hardness and layer counts must be whole numbers. Fan percentages must be whole numbers from 0 to 100. Flags accept JSON booleans, 0 or 1, and the strings `"0"` or `"1"`. Empty slots, `null`, `""` and `"nil"` keep their defaults. For array settings only the first slot is used.

Missing or blank profile names use the filename without `.json`. The preview and INI share the same names. Repeated names receive ` (2)`, ` (3)` and so on, skipping names already present. Brackets become parentheses and line breaks become spaces so names fit in one INI section header.

The preview names skipped files. When filenames repeat, the last valid file replaces the earlier one in place. You can pick the same file again after editing it.

Files read concurrently. Imports take effect in selection order, even when a later file finishes reading first. Clearing the list discards pending imports. Removing another profile keeps the selected filename active.

The importer keeps validated source profiles separate from the preview. Changing a printer or firmware rebuilds the preview and downloadable bundle together. The preview shows the first selected target. A saved preference for a retired printer falls back to the page defaults if no saved targets remain available.

## Target printers

| Target | Suffix | Volumetric speed | Examples |
|--------|--------|-----------------|----------|
| Normal flow | `@NORMAL` | Capped at 15 mm³/s | MK3S, Mini+ |
| High flow | `@HIGH` | Native (uncapped) | MK4, Core One |

A source speed of zero disables the filament limit. Normal flow applies the 15 mm³/s cap in that case. High flow preserves zero. Both formats reserve preset names case-insensitively so a batch can be saved on Windows and macOS.

For 2.x, when both targets are selected, each profile is exported twice with the appropriate suffix (e.g., `addnorth PLA Economy @NORMAL` and `addnorth PLA Economy @HIGH`). When only one target is selected, profiles use their plain name without a suffix.

## What gets converted

- **Temperatures** -- nozzle, bed (from textured plate, falling back to smooth), chamber
- **Cooling** -- fan speeds, bridge fan, fan-off layers, full-fan layer, layer-time thresholds
- **Retraction** -- length, speed, deretraction speed, z-hop, wipe, minimum travel (only when the Bambu profile sets them)
- **Motion** -- max volumetric speed (with optional hardware cap), min print speed, pressure advance (2.x G-code or optional 3.x calibration)
- **Material** -- type, density, cost, flow ratio, colour, solubility

## What gets skipped

These Bambu-specific fields have no PrusaSlicer equivalent:

- AMS / multi-extruder variant arrays, filament cutting distances
- Scarf joint / seam settings
- Plate-specific temps beyond textured/smooth (cool plate, engineering plate, supertack)
- Exhaust fan, air filtration, pre-cooling
- Calibration coefficients (counter/hole coef), adhesiveness category
- Bambu-specific G-code conditionals in `filament_start_gcode`

## Limitations

- Retraction values from Bambu profiles may need tuning -- Bambu printers use different extruder geometry than Prusa direct-drive systems
- In 2.x, pressure advance is injected as `M900` (Marlin) or `SET_PRESSURE_ADVANCE` (Klipper) in the filament start G-code -- you may want to recalibrate PA for your specific printer
- The `required_nozzle_HRC` field (hardened nozzle for composites) is noted in filament notes but not enforced

## Importing into PrusaSlicer

### PrusaSlicer 3.x (experimental)

Select **PrusaSlicer 3.x** and choose the flow target independently. The exporter targets the internal user preset format of [3.0.0-beta1](https://github.com/prusa3d/PrusaSlicer/releases/tag/version_3.0.0-beta1) with Prusa Research FFF 1.0.22. Other releases and vendor repositories may differ.

1. Locate the active data directory (beta1 uses `PrusaSlicer3-dev`), back up your presets and close the slicer.
2. Unzip batches. Copy the individual `filament-*.yaml` files directly into `presets/user/prusa-research-fff/PrusaResearch/` under that directory. Create missing folders. Keep existing files and avoid overwriting presets. Leave `presets/local/` untouched.
3. Restart PrusaSlicer with a compatible printer and look for the `FC - ` prefix. If both targets were selected, choose the `NORMAL` or `HIGH` variant. Check temperatures, cooling, flow, nozzle and sheet compatibility before printing.

Each preset has its own file because removing a preset deletes its backing file. Names are shortened, cleaned of reserved characters including `@` and deduplicated case-insensitively within a download. The original name is in the notes. Each conversion generates fresh IDs. The browser cannot detect existing presets on disk.

| Input | Inherited preset |
| --- | --- |
| PLA, PETG, ABS, ASA | Generic PLA, Generic PETG, Generic ABS, Generic ASA respectively |
| TPU | Generic FLEX |
| PA-CF | `*PACF*` with abrasive and carbon-fibre metadata and a 0.4 mm minimum nozzle |

Unsupported materials block the batch until you remove them or change format. Flow targets control the speed cap only. Inherited printer conditions still apply. Use a hardened nozzle for abrasive materials. Leave the optional pressure advance field blank to keep the parent's calibration and start G-code. For one filament and one target you can enter your own measured pressure advance. The 3.x exporter never copies Bambu pressure advance or injects start G-code.

### PrusaSlicer 2.x (tested with 2.9.8)

1. **File > Import > Import Config Bundle**
2. Select the bundled `.ini` file
3. PrusaSlicer creates a named preset for each `[filament:Name]` section automatically

## How to export from Bambu Studio

In Bambu Studio: right-click a filament preset and select **Export**. This produces the `.json` file this tool accepts.

See the [Bambu Lab wiki](https://wiki.bambulab.com/en/bambu-studio/export-filament) for detailed instructions.

## Development

Use the latest Node.js 24 or 26 release. CI tests both versions.

```sh
npm ci
npm run dev          # live reload on http://127.0.0.1:3333
npm run build        # generate the static site in dist/
npm run check        # lint, ast-grep and type checks
npm run fix          # apply available ast-grep and ESLint fixes
npm run test:unit    # converter regression tests
npx playwright install chromium --only-shell
npm run e2e          # check both the Pages build and the dev server
```

The development server uses esbuild's watch and serve APIs. Set `PORT` to change the port. It serves the app from memory on loopback and reloads the page when the HTML, CSS, application modules or vendor bundle change.

The application modules stay native ES modules. A relative import map points `@voxpelli/typed-utils`, `@voxpelli/dom-utils` and `fflate` to one local `vendor.js` bundle. Add any new browser imports to `scripts/vendor.js` too. Node tests use the packages directly.

GitHub Pages publishes `dist/`. Run `npm run build` followed by `npm run e2e-serve` to preview those files without the live-reload client.

### Verify with PrusaSlicer

The Windows import workflow runs Playwright against the Pages build and checks pinned, SHA-256 verified releases. It imports the 2.9.8 INI bundles through the GUI. For 3.0.0-beta1 it checks the schema, preset discovery, IDs, resolved settings, individual file removal and a cube slice through the CLI. A negative control confirms beta1 still drops a legacy retraction key even when loading succeeds.

To run the native check locally, use Node 24 or 26 and an isolated test account with the beta1 launcher. The scratch directory must exist. The script creates a fresh data directory there and retains it for inspection.

```sh
npm run build
npx playwright test --project=pages --grep '@slicer'
node test/prusaslicer/verify.js /path/to/launcher /path/to/scratch test-results/*-pages/native.yaml test-results/*-pages/native.zip
```

Before claiming GUI support, test on macOS and Windows with two disposable presets. Restart, edit and rename one, remove it in the GUI, then restart again and confirm that the other survives. Do not print the synthetic CI fixtures.

## Built with

The original mockup was built by [Google Gemini](https://gemini.google.com/). The project was then developed and refined with [Claude Code](https://claude.ai/claude-code) -- Anthropic's CLI for Claude. The design system, conversion logic, progressive enhancements, and test suite were all shaped through iterative AI-assisted sessions.

## License

MIT
