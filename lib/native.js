import { strToU8, zipSync } from 'fflate';

/** @import { ConvertedProfile } from './converter.js' */

/** @typedef {{ filename: string, yaml: string }} PresetFile */

// Parent IDs and ranges from Prusa Research FFF 1.0.22 and beta1 --export-config-schema.
const parents = new Map([
  ['PLA', 'Generic PLA'],
  ['PETG', 'Generic PETG'],
  ['ABS', 'Generic ABS'],
  ['ASA', 'Generic ASA'],
  ['TPU', 'Generic FLEX'],
  ['PA-CF', '*PACF*'],
]);

/**
 * @param {string} source
 * @returns {string}
 */
export function nativeName (source) {
  // The CLI accepts @, but the GUI reserves it for hardware variants.
  // Leave space for the prefix, flow target and collision suffix on disk.
  const clean = source.normalize('NFKC')
    .replaceAll(/[<>[\]:/\\|?*"@\p{Cc}]/gu, ' ')
    .replaceAll('(modified)', '')
    .replaceAll(/\s+/gu, ' ')
    .trim();
  return 'FC - ' + ([...clean].slice(0, 48).join('').replace(/[ .]+$/u, '') || 'Filament');
}

/**
 * @param {string} key
 * @param {string} value
 * @param {number} max
 * @returns {number}
 */
function integer (key, value, max) {
  const number = Number(value);
  if (!Number.isInteger(number) || number < 0 || number > max) {
    throw new TypeError(`${key} must be a whole number between 0 and ${max}`);
  }
  return number;
}

/**
 * @param {ConvertedProfile} p
 * @param {string} original
 * @param {number | undefined} calibrated
 * @returns {PresetFile}
 */
export function nativePreset (p, original, calibrated) {
  const type = p.filament_type.toUpperCase();
  const parent = parents.get(type);
  if (!parent) throw new TypeError(`Unsupported 3.x material “${type}”. Remove this profile or choose 2.x.`);
  if (Number(p.extrusion_multiplier) > 2) throw new TypeError('Flow ratio exceeds the 3.x maximum of 2');
  if (calibrated !== undefined && (!Number.isFinite(calibrated) || calibrated < 0)) {
    throw new TypeError('Enter a non-negative calibrated pressure advance or leave it blank');
  }

  // Only fixed, known keys are emitted. Never copy Bambu G-code. Leave the
  // parent's pressure advance and start code intact unless explicitly calibrated.
  const values = {
    filament_type: type,
    filament_vendor: p.filament_vendor,
    filament_density: Number(p.filament_density),
    filament_cost: Number(p.filament_cost),
    filament_colour: p.filament_colour || undefined,
    filament_soluble: p.filament_soluble === '1',
    filament_abrasive: p._needsHardenedNozzle ? true : undefined,
    extrusion_multiplier: Number(p.extrusion_multiplier),
    temperature: integer('Temperature', p.temperature, 1500),
    first_layer_temperature: integer('First layer temperature', p.first_layer_temperature, 1500),
    bed_temperature: integer('Bed temperature', p.bed_temperature, 300),
    first_layer_bed_temperature: integer('First layer bed temperature', p.first_layer_bed_temperature, 300),
    chamber_temperature: p.chamber_temperature === undefined ? undefined : integer('Chamber temperature', p.chamber_temperature, 1000),
    cooling: p.cooling === '1',
    fan_always_on: p.fan_always_on === '1',
    min_fan_speed: Number(p.min_fan_speed),
    max_fan_speed: Number(p.max_fan_speed),
    bridge_fan_speed: Number(p.bridge_fan_speed),
    disable_fan_first_layers: integer('Fan off layers', p.disable_fan_first_layers, 1000),
    full_fan_speed_layer: integer('Full fan layer', p.full_fan_speed_layer, 1000),
    fan_below_layer_time: integer('Fan layer time', p.fan_below_layer_time, 1000),
    slowdown_below_layer_time: integer('Slowdown layer time', p.slowdown_below_layer_time, 1000),
    min_print_speed: Number(p.min_print_speed),
    filament_max_volumetric_speed: Number(p.filament_max_volumetric_speed),
    filament_notes: `${p.filament_notes}\nSource: ${original}`,
    retract_length: optionalNumber(p.filament_retract_length),
    retract_speed: optionalNumber(p.filament_retract_speed),
    deretract_speed: optionalNumber(p.filament_deretract_speed),
    retract_lift: optionalNumber(p.filament_retract_lift),
    retract_before_travel: optionalNumber(p.filament_retract_before_travel),
    retract_layer_change: optionalFlag(p.filament_retract_layer_change),
    wipe: optionalFlag(p.filament_wipe),
    pressure_advance: calibrated === undefined ? undefined : 'enabled',
    pressure_advance_value: calibrated,
  };

  // JSON-quoted scalars are valid YAML. One document per file because
  // PrusaSlicer deletes the entire backing file when removing a preset.
  const lines = [
    'kind: filament',
    `name: ${JSON.stringify(p.name)}`,
    `id: "${globalThis.crypto.randomUUID()}"`,
    'inherits:',
    `  - ${JSON.stringify(parent)}`,
    'values:',
  ];
  for (const [key, value] of Object.entries(values)) {
    if (value !== undefined) lines.push(`  ${key}: ${JSON.stringify(value)}`);
  }
  return { filename: `filament-${p.name}.yaml`, yaml: lines.join('\n') + '\n' };
}

/**
 * @param {string | undefined} value
 * @returns {boolean | undefined}
 */
function optionalFlag (value) {
  return value === undefined ? undefined : value === '1';
}

/**
 * @param {string | undefined} value
 * @returns {number | undefined}
 */
function optionalNumber (value) {
  return value === undefined ? undefined : Number(value);
}

/**
 * @param {PresetFile[]} files
 * @returns {Uint8Array}
 */
export function zipPresets (files) {
  // eslint-disable-next-line n/no-sync -- in-memory browser download of small text files
  return zipSync(Object.fromEntries(files.map(({ filename, yaml }) => [filename, strToU8(yaml)])));
}
