import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { convertProfile, generateBundle, generateIni, mergeProfiles, parseProfile } from '../../lib/converter.js';
import { createImporter, createPreview } from '../../lib/profiles.js';

/** @import { ImportedProfile } from '../../lib/profiles.js' */

/**
 * @param {string} name
 * @returns {string}
 */
function source (name) {
  return JSON.stringify({ name, filament_type: [' ASA '], filament_max_volumetric_speed: 25, pressure_advance: '0.2' });
}

/**
 * @param {string} filename
 * @returns {ImportedProfile}
 */
function imported (filename) {
  return { filename, rawConfig: parseProfile(source(filename)) };
}

describe('ordered imports', () => {
  it('keeps the most recently selected valid replacement when reads finish out of order', async () => {
    /** @type {ImportedProfile[]} */
    let profiles = [];
    const queue = createImporter(incoming => { profiles = mergeProfiles(profiles, incoming); });
    /** @type {PromiseWithResolvers<string>} */
    const slow = Promise.withResolvers();
    const first = queue.add([{ name: 'a.json', text: () => slow.promise }]);
    const second = queue.add([{ name: 'a.json', text: async () => source('new') }]);
    const failed = queue.add([{ name: 'a.json', text: async () => '{}' }]);
    slow.resolve(source('old'));
    await Promise.all([first, second, failed]);
    assert.deepEqual(profiles, [{ filename: 'a', rawConfig: parseProfile(source('new')) }]);
  });

  it('clears pending batches and lets a fresh import complete immediately', async () => {
    /** @type {string[]} */
    const received = [];
    const queue = createImporter(incoming => {
      received.push(...incoming.map(profile => profile.filename));
    });
    /** @type {PromiseWithResolvers<string>} */
    const slow = Promise.withResolvers();
    const pending = queue.add([{ name: 'old.json', text: () => slow.promise }]);
    queue.clear();
    await queue.add([{ name: 'new.json', text: async () => source('new') }]);
    assert.deepEqual(received, ['new']);
    slow.resolve(source('old'));
    await pending;
    assert.deepEqual(received, ['new']);
  });
});

describe('preview state', () => {
  it('keeps selection by filename after removal or replacement and falls back when removed', () => {
    const b = imported('b');
    const c = imported('c');
    const before = createPreview([imported('a'), b, c], 'b', ['standard'], 'marlin');
    assert.ok(before);
    const after = createPreview([b, c], before.active.filename, ['standard'], 'marlin');
    assert.equal(after?.active.filename, 'b');
    const replaced = createPreview([{ ...b, rawConfig: parseProfile(source('changed')) }, c], 'b', ['standard'], 'marlin');
    assert.equal(replaced?.active.converted.name, 'changed');
    assert.equal(createPreview([c], 'b', ['standard'], 'marlin')?.active.filename, 'c');
  });

  it('does not expose a download without both an input and a printer', () => {
    assert.equal(createPreview([], undefined, ['standard'], 'marlin'), undefined);
    assert.equal(createPreview([imported('a')], undefined, [], 'marlin'), undefined);
  });

  it('uses the preview conversion in the bundle without changing the source or preview name', () => {
    const input = imported('a');
    const state = createPreview([input], undefined, ['standard', 'coreone'], 'klipper');
    assert.ok(state);
    assert.equal(state.total, 2);
    assert.equal(state.active.converted.name, 'a');
    assert.equal(state.active.converted.filament_max_volumetric_speed, '15');
    assert.equal(state.output.kind, 'ini');
    assert.match(state.output.ini, /\[filament:a @NORMAL\][\s\S]*filament_max_volumetric_speed = 15\n/u);
    assert.match(state.output.ini, /\[filament:a @HIGH\][\s\S]*filament_max_volumetric_speed = 25\n/u);
    assert.equal(state.output.ini.match(/SET_PRESSURE_ADVANCE ADVANCE=0\.2/gu)?.length, 2);
    assert.deepEqual(input, imported('a'));
  });

  it('normalizes padded material names before applying cooling rules', () => {
    const data = convertProfile(imported('a').rawConfig, 'standard');
    assert.equal(data.filament_type, 'ASA');
    assert.equal(data.fan_always_on, '0');
    assert.match(generateIni(data, 'marlin'), /filament_type = ASA\n/u);
  });

  it('rejects unknown runtime choices instead of guessing hardware or G-code', () => {
    const { rawConfig } = imported('a');
    // @ts-expect-error Exercise a JavaScript caller outside the typed contract.
    assert.throws(() => convertProfile(rawConfig, 'retired'), /Unsupported printer target/u);
    const converted = convertProfile(rawConfig, 'standard');
    // @ts-expect-error Exercise a JavaScript caller outside the typed contract.
    assert.throws(() => generateIni(converted, 'retired'), /Unsupported firmware/u);
  });
});

describe('INI section identity', () => {
  it('uses the filename for a missing or blank name and keeps preview labels in sync', () => {
    const profiles = [
      { filename: 'red', rawConfig: { filament_type: 'PLA' } },
      { filename: 'blue', rawConfig: { name: '  ', filament_type: 'ASA' } },
      { filename: 'green', rawConfig: { name: 'red', filament_type: 'PETG' } },
    ];
    const state = createPreview(profiles, 'green', ['standard', 'coreone'], 'marlin');
    assert.ok(state);
    assert.deepEqual(state.entries.map(entry => entry.converted.name), ['red', 'blue', 'red (2)']);
    assert.equal(state.active.filename, 'green');
    assert.equal(state.active.converted.name, 'red (2)');
    assert.equal(state.output.kind, 'ini');
    assert.deepEqual(state.output.ini.match(/^\[filament:.*\]$/gmu), [
      '[filament:red @NORMAL]', '[filament:blue @NORMAL]', '[filament:red (2) @NORMAL]',
      '[filament:red @HIGH]', '[filament:blue @HIGH]', '[filament:red (2) @HIGH]',
    ]);
    assert.equal(profiles[2]?.rawConfig.name, 'red');
  });

  it('reserves names case-insensitively for both preview and direct INI exports', () => {
    const profiles = [
      { filename: 'PLA', rawConfig: { filament_type: 'PLA' } },
      { filename: 'other', rawConfig: { name: 'pla' } },
      { filename: 'reserved', rawConfig: { name: 'Pla (2)' } },
    ];
    const state = createPreview(profiles, 'other', ['standard'], 'marlin');
    assert(state?.output.kind === 'ini');
    assert.equal(state.active.converted.name, 'pla (3)');
    const ini = generateBundle(['PLA', 'pla', 'Pla (2)'].map(name => convertProfile({ name }, 'standard')), 'marlin');
    assert.equal(state.output.ini, ini);
    assert.deepEqual(ini.match(/^\[filament:.*\]$/gmu), [
      '[filament:PLA]', '[filament:pla (3)]', '[filament:Pla (2)]',
    ]);
  });

  it('keeps canonical Unicode spellings distinct on disk', () => {
    const profiles = ['Blå', 'BLA\u030A'].map(name => convertProfile({ name }, 'standard'));
    assert.deepEqual(generateBundle(profiles, 'marlin').match(/^\[filament:.*\]$/gmu),
      ['[filament:Blå]', '[filament:BLA\u030A (2)]']);
  });

  it('reserves numbered originals and de-duplicates normalized section names without mutating profiles', () => {
    const names = ['PLA', 'PLA', 'PLA (2)', 'PLA', 'PLA [red]', 'PLA (red)', 'Line\nbreak'];
    const profiles = names.map(name => convertProfile({ name }, 'standard'));
    const ini = generateBundle(profiles, 'marlin');
    assert.deepEqual(ini.match(/^\[filament:.*\]$/gmu), [
      '[filament:PLA]', '[filament:PLA (3)]', '[filament:PLA (2)]', '[filament:PLA (4)]',
      '[filament:PLA (red)]', '[filament:PLA (red) (2)]', '[filament:Line break]',
    ]);
    assert.deepEqual(profiles.map(profile => profile.name), names);
    assert.equal(generateBundle(profiles, 'marlin'), ini);
  });
});

describe('setting validation', () => {
  it('rejects invalid numbers in every converted numeric field, including optional overrides', () => {
    for (const key of [
      'filament_density', 'filament_cost', 'filament_flow_ratio', 'filament_max_volumetric_speed',
      'pressure_advance', 'required_nozzle_HRC', 'nozzle_temperature', 'nozzle_temperature_initial_layer',
      'textured_plate_temp', 'textured_plate_temp_initial_layer', 'hot_plate_temp', 'hot_plate_temp_initial_layer',
      'chamber_temperatures', 'fan_min_speed', 'fan_max_speed', 'overhang_fan_speed',
      'close_fan_the_first_x_layers', 'full_fan_speed_layer', 'fan_cooling_layer_time',
      'slow_down_layer_time', 'slow_down_min_speed', 'filament_retraction_length',
      'filament_retraction_speed', 'filament_deretraction_speed', 'filament_z_hop',
      'filament_retraction_minimum_travel',
    ]) {
      for (const value of ['bad', '42mm', false, -1, {}, [5]]) {
        const raw = { filament_type: 'PLA', [key]: [value] };
        assert.throws(() => parseProfile(JSON.stringify(raw)), { name: 'TypeError', message: `Invalid ${key}` });
        assert.throws(() => convertProfile(raw, 'standard'), TypeError);
      }
    }
  });

  it('enforces percentage and whole-number fields while allowing decimal measurements', () => {
    for (const [key, value] of Object.entries({
      fan_min_speed: 101,
      overhang_fan_speed: '1.25',
      full_fan_speed_layer: 1.1,
      nozzle_temperature: '210.5',
      filament_density: 0,
      filament_flow_ratio: '0',
    })) {
      assert.throws(() => parseProfile(JSON.stringify({ filament_type: 'PLA', [key]: value })), TypeError);
    }
    const raw = parseProfile(JSON.stringify({
      filament_type: 'PLA',
      nozzle_temperature: ['210.0', 'unused'],
      fan_max_speed: 100,
      filament_flow_ratio: '.98',
      filament_cost: 0,
      filament_z_hop: 0.25,
      pressure_advance: 0.0000001,
    }));
    const converted = convertProfile(raw, 'standard');
    assert.equal(converted.temperature, '210');
    assert.equal(converted.extrusion_multiplier, '.98');
    assert.equal(converted.filament_retract_lift, '0.25');
    assert.equal(converted._pressureAdvance, '0.0000001');
    assert.equal(converted.filament_cost, '0');
  });

  it('checks each flag and converts JSON booleans to slicer bits', () => {
    for (const key of [
      'enable_overhang_bridge_fan', 'slow_down_for_layer_cooling', 'filament_soluble',
      'filament_retract_when_changing_layer', 'filament_wipe', 'enable_pressure_advance',
    ]) {
      for (const invalid of ['yes', 2, '0.5', {}, [1]]) {
        assert.throws(() => parseProfile(JSON.stringify({ filament_type: 'PLA', [key]: [invalid] })), TypeError);
      }
    }
    const raw = parseProfile(JSON.stringify({
      filament_type: 'PLA',
      enable_overhang_bridge_fan: true,
      overhang_fan_speed: 42,
      slow_down_for_layer_cooling: [false],
      filament_soluble: [true],
      filament_wipe: 1,
      filament_retract_when_changing_layer: false,
      enable_pressure_advance: false,
      pressure_advance: '0.02',
    }));
    const data = convertProfile(raw, 'standard');
    assert.equal(data.bridge_fan_speed, '42');
    assert.equal(data.cooling, '0');
    assert.equal(data.filament_soluble, '1');
    assert.equal(data.filament_wipe, '1');
    assert.equal(data.filament_retract_layer_change, '0');
    assert.equal(data._pressureAdvance, '0.02');
  });

  it('preserves empty slot defaults and omitted optional settings', () => {
    for (const empty of ['null', '""', '"nil"', '[]', '[null]']) {
      const raw = parseProfile(`{
        "filament_type": "PLA",
        "nozzle_temperature": ${empty},
        "filament_retraction_length": ${empty},
        "filament_wipe": ${empty},
        "slow_down_for_layer_cooling": ${empty}
      }`);
      const data = convertProfile(raw, 'standard');
      assert.equal(data.temperature, '210');
      assert.equal(data.filament_retract_length, undefined);
      assert.equal(data.filament_wipe, undefined);
      assert.equal(data.cooling, '1');
    }
  });
});
