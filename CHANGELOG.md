# Changelog

## Unreleased

### Added

* Export native PrusaSlicer 3 presets. The beta1 import check now verifies
  the normal-flow cap in both the imported preset and sliced G-code.

### Fixed

* Apply the 15 mm³/s normal-flow cap when the source has no filament limit.
  High flow keeps the original zero and the preview explains what it means.
* Keep INI presets distinct when names differ only in case or Unicode
  normalization. Reserve existing numbered names before adding suffixes.
