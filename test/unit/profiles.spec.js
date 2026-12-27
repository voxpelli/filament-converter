import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { convertProfile, generateIni, mergeProfiles, parseProfile } from '../../lib/converter.js';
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
    assert.match(state.ini, /\[filament:a @NORMAL\][\s\S]*filament_max_volumetric_speed = 15\n/u);
    assert.match(state.ini, /\[filament:a @HIGH\][\s\S]*filament_max_volumetric_speed = 25\n/u);
    assert.equal(state.ini.match(/SET_PRESSURE_ADVANCE ADVANCE=0\.2/gu)?.length, 2);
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
