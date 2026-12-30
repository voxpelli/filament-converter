import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { isObject } from '@voxpelli/typed-utils';
import { strFromU8, unzipSync } from 'fflate';
import { parse } from 'yaml';

import { nativeName, zipPresets } from '../../lib/native.js';
import { createPreview } from '../../lib/profiles.js';

/**
 * @param {Record<string, unknown>} raw
 * @param {number} [calibrated]
 * @returns {Record<string, unknown>}
 */
function values (raw, calibrated) {
  const state = createPreview([{ filename: 'PLA', rawConfig: { filament_type: 'PLA', ...raw } }],
    undefined, ['standard'], 'marlin', calibrated === undefined ? { useYaml: true } : { useYaml: true, calibrated });
  assert(state?.output.kind === 'native');
  const [file] = state.output.files;
  assert(file);
  const preset = /** @type {unknown} */ (parse(file.yaml));
  assert(isObject(preset) && isObject(preset['values']));
  return preset['values'];
}

describe('native PrusaSlicer presets', () => {
  it('caps an unlimited source only for normal flow in both formats', () => {
    for (const speed of [0, ['0.0']]) {
      const profiles = [{ filename: 'PLA', rawConfig: { filament_type: 'PLA', filament_max_volumetric_speed: speed } }];
      const ini = createPreview(profiles, undefined, ['standard', 'coreone'], 'marlin');
      assert(ini?.output.kind === 'ini');
      assert.equal(ini.active.converted._wasCapped, true);
      assert.equal(ini.active.converted._rawMVS, 0);
      assert.deepEqual(ini.output.ini.match(/^filament_max_volumetric_speed = .*$/gmu),
        ['filament_max_volumetric_speed = 15', 'filament_max_volumetric_speed = 0']);
      const yaml = createPreview(profiles, undefined, ['standard', 'coreone'], 'marlin', { useYaml: true });
      assert(yaml?.output.kind === 'native');
      assert.deepEqual(yaml.output.files.map(file => {
        const preset = /** @type {unknown} */ (parse(file.yaml));
        assert(isObject(preset) && isObject(preset['values']));
        return preset['values']['filament_max_volumetric_speed'];
      }), [15, 0]);
    }
  });

  it('reserves numbered originals after Unicode, case and filename normalization', () => {
    const profiles = ['A@B', 'a:b', 'Ａ B (2)', 'A/B'].map((name, i) => ({
      filename: String(i), rawConfig: { name, filament_type: 'PLA', filament_max_volumetric_speed: 25 },
    }));
    const preview = createPreview(profiles, '1', ['standard', 'coreone'], 'marlin', { useYaml: true });
    assert(preview?.output.kind === 'native');
    assert.equal(preview.active.converted.name, 'FC - a b (3)');
    const { files } = preview.output;
    // eslint-disable-next-line n/no-sync -- in-memory test archive
    const archive = unzipSync(zipPresets(files));
    assert.deepEqual(Object.keys(archive), ['NORMAL', 'HIGH'].flatMap(flow =>
      ['A B', 'a b (3)', 'A B (2)', 'A B (4)'].map(name => `filament-FC - ${name} - ${flow}.yaml`)));
    const ids = new Set();
    for (const [filename, bytes] of Object.entries(archive)) {
      const preset = /** @type {unknown} */ (parse(strFromU8(bytes)));
      assert(isObject(preset) && typeof preset['id'] === 'string');
      ids.add(preset['id']);
      assert.equal(`filament-${String(preset['name'])}.yaml`, filename);
      assert.partialDeepStrictEqual(preset, {
        inherits: ['Generic PLA'],
        values: { filament_max_volumetric_speed: filename.endsWith('HIGH.yaml') ? 25 : 15 },
      });
    }
    assert.equal(ids.size, 8);
  });

  it('keeps names portable and user text inside quoted scalars', () => {
    assert.equal(nativeName(' \t@[]<>?:|*/\\" (modified)...'), 'FC - Filament');
    assert.equal(nativeName('x'.repeat(500)), 'FC - ' + 'x'.repeat(48));
    const name = 'Red @BBL\n---\nkind: printer';
    const notes = 'One\\nTwo\r\n"quoted"\n  start_filament_gcode: M900';
    const data = values({ name, filament_notes: notes, filament_vendor: 'true', default_filament_colour: '#ABCDEF' });
    assert.equal(data['filament_vendor'], 'true');
    assert.equal(data['filament_colour'], '#ABCDEF');
    assert.equal(data['filament_notes'], `${notes.replace('\r', '')}\nConverted from Bambu Studio profile\nSource: ${name}`);
    assert(!('start_filament_gcode' in data));
  });

  it('preserves zero, false and absent overrides without transferring firmware calibration', () => {
    const data = values({
      pressure_advance: '0.32',
      enable_pressure_advance: true,
      filament_wipe: false,
      filament_retraction_length: 0,
      filament_z_hop: 'nil',
      chamber_temperatures: 0,
    });
    assert.equal(data['retract_length'], 0);
    assert.equal(data['chamber_temperature'], 0);
    assert.equal(data['wipe'], false);
    for (const key of ['filament_retract_length', 'retract_lift', 'retract_layer_change', 'pressure_advance', 'pressure_advance_value', 'start_filament_gcode']) {
      assert(!(key in data), key);
    }
    assert.equal(values({}, 0)['pressure_advance_value'], 0);
    assert.equal(values({ required_nozzle_HRC: 45 })['filament_abrasive'], true);
  });

  it('blocks unsupported materials, out-of-schema settings and ambiguous calibration', () => {
    for (const settings of [
      { filament_type: 'PLA-CF' }, { fan_cooling_layer_time: 2.5 }, { slow_down_layer_time: 1001 },
      { nozzle_temperature: 1501 }, { hot_plate_temp: 301 }, { filament_flow_ratio: 2.1 },
    ]) {
      const rawConfig = { filament_type: 'PLA', ...settings };
      const state = createPreview([{ filename: 'bad', rawConfig }], undefined, ['standard'], 'marlin', { useYaml: true });
      assert.equal(state?.output.kind, 'blocked');
    }
    const input = [{ filename: 'a', rawConfig: { filament_type: 'ASA' } }];
    const state = createPreview(input, undefined, ['standard', 'coreone'], 'marlin', { useYaml: true, calibrated: 0.02 });
    assert.equal(state?.output.kind, 'blocked');
  });
});
