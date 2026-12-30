# Changelog

## Unreleased

### Fixed

* Apply the 15 mm³/s normal-flow cap when the source has no filament limit.
  High flow keeps the original zero and the preview explains what it means.
* Keep INI presets distinct when names differ only in case or Unicode
  normalization. Reserve existing numbered names before adding suffixes.
