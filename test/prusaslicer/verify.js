/* eslint-disable security/detect-non-literal-fs-filename -- fixed fixture names in a dedicated temporary directory */
// Run against the two real Pages downloads. The expectations deliberately
// don't import the converter, and all slicer writes go to a fresh directory.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { copyFile, mkdir, mkdtemp, readFile, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import process from 'node:process';
import { promisify } from 'node:util';

import { isObject, typesafeIsArray } from '@voxpelli/typed-utils';
import { unzipSync } from 'fflate';
import { parse } from 'yaml';

const [launcher, parent, single, batch] = process.argv.slice(2);
assert(launcher && parent && single && batch, 'Expected launcher, scratch directory, YAML and ZIP');
const exe = path.resolve(launcher);
const work = await mkdtemp(path.join(path.resolve(parent), 'fc-'));
const data = path.join(work, 'data');
const user = path.join(data, 'presets/user/prusa-research-fff/PrusaResearch');
await mkdir(user, { recursive: true });
const printer = ['--printer-profile', 'Prusa MINI & MINI+ 0.4'];
const speed = '0.20mm SPEED @MINI 0.4';
const execute = promisify(execFile);

/**
 * @param {string[]} args
 * @param {boolean} [negative]
 * @returns {Promise<void>}
 */
async function run (args, negative = false) {
  const { stderr, stdout } = await execute(exe, ['--datadir', data, ...args], {
    cwd: path.dirname(exe),
    timeout: 60000,
    maxBuffer: 8 * 1024 * 1024,
    // eslint-disable-next-line n/no-process-env -- retain the normal launcher environment
    env: { ...process.env, XDG_CONFIG_HOME: path.join(work, 'config') },
  });
  const log = stdout + stderr;
  if (negative) assert.match(log, /Invalid key filament_retract_length/u);
  else assert.doesNotMatch(log, /Invalid key|Loading user (?:bundle|preset) .*failed/iu);
}

/**
 * @param {string} file
 * @returns {Promise<Record<string, unknown>>}
 */
async function json (file) {
  const raw = /** @type {unknown} */ (JSON.parse(await readFile(file, 'utf8')));
  assert(isObject(raw));
  return raw;
}

// Compare every emitted value and its type with the pinned slicer schema.
const schemaFile = path.join(work, 'schema.json');
await run(['--export-config-schema', schemaFile]);
const schema = await json(schemaFile);
/** @type {Map<string, Record<string, unknown>>} */
const fields = new Map();
for (const section of ['print', 'filament']) {
  const group = schema[section];
  assert(isObject(group) && typesafeIsArray(group['items']));
  for (const item of group['items']) {
    assert(isObject(item) && typeof item['name'] === 'string');
    const overrides = item['overrides_in'];
    if (section === 'filament' || (typesafeIsArray(overrides) && overrides.includes('Filament'))) {
      fields.set(item['name'], item);
    }
  }
}

const ids = new Set();
/**
 * @param {string} name
 * @param {string} yaml
 * @param {Record<string, unknown>} expected
 * @returns {Promise<string>}
 */
async function verify (name, yaml, expected) {
  const preset = /** @type {unknown} */ (parse(yaml));
  assert(isObject(preset) && preset['kind'] === 'filament' && preset['name'] === name);
  const id = preset['id'];
  assert(typeof id === 'string' && id && !ids.has(id));
  ids.add(id);
  const values = preset['values'];
  assert(isObject(values));
  assert(!('start_filament_gcode' in values));
  if (name !== 'FC - Probe') {
    assert(!('pressure_advance' in values) && !('pressure_advance_value' in values));
  }
  for (const [key, value] of Object.entries(values)) {
    const field = fields.get(key);
    assert(field, key);
    switch (field['type']) {
      case 'Int': assert(Number.isInteger(value), key); break;
      case 'Float': assert(Number.isFinite(value), key); break;
      case 'Bool': assert.equal(typeof value, 'boolean', key); break;
      case 'String': assert.equal(typeof value, 'string', key); break;
      case 'Enum': assert(typesafeIsArray(field['enum_values']) && field['enum_values'].includes(value), key); break;
      default: assert.fail(key);
    }
    if (typeof value === 'number') {
      if (typeof field['min'] === 'number') assert(value >= field['min'], key);
      if (typeof field['max'] === 'number') assert(value <= field['max'], key);
    }
  }

  const selected = await select(name);
  const saved = await json(selected);
  const config = saved['configuration'];
  assert(isObject(config) && isObject(config['filament_settings']));
  const material = { name: name + '@MINI 0.4', id };
  assert.partialDeepStrictEqual(saved, { preset: { hw_config: { repo_version: '1.0.22' }, materials: [material] } });
  if (name === 'FC - PA-CF BBL') {
    assert.partialDeepStrictEqual(saved, {
      preset: {
        materials: [{
          features: {
            '$.tags': ['abrasive', 'contains_carbon_fiber'], '$.properties.min_nozzle_diameter': 0.4,
          },
        }],
      },
    });
  }
  for (const [key, value] of Object.entries({ ...values, ...expected })) {
    assert.deepEqual(config['filament_settings'][key], [value], `${name} / ${key}`);
  }
  process.stdout.write(`Verified ${name} with ${Object.keys(values).length} exported settings\n`);
  return selected;
}

/**
 * @param {string} name
 * @param {boolean} [negative]
 * @returns {Promise<string>}
 */
async function select (name, negative = false) {
  const file = path.join(work, name + '.json');
  await run([...printer, '--print-profile', speed, '--tool-print-profile', 'no tool',
    '--material-profile', name + '@MINI 0.4', '--save', file], negative);
  return file;
}

const types = ['PLA', 'PETG', 'ABS', 'ASA', 'TPU', 'PA-CF'];
// eslint-disable-next-line n/no-sync -- in-memory browser archive
const archive = unzipSync(await readFile(batch));
const names = types.map(type => `FC - ${type} BBL`);
assert.deepEqual(Object.keys(archive).sort(), names.map(name => `filament-${name}.yaml`).sort());
const probe = 'FC - Probe';
const probeFile = path.join(user, 'filament-FC - Probe.yaml');
await copyFile(single, probeFile);
for (const name of names) {
  const filename = `filament-${name}.yaml`;
  const bytes = archive[filename];
  assert(bytes);
  await writeFile(path.join(user, filename), bytes, { flag: 'wx' });
}

const discovery = path.join(work, 'profiles.json');
await run([...printer, '--query-print-tool-filament-profiles', '--output', discovery]);
const discovered = await json(discovery);
const list = discovered['print_profiles'];
assert(typesafeIsArray(list));
const profile = list.find(entry => isObject(entry) && entry['name'] === speed);
assert(isObject(profile) && typesafeIsArray(profile['filament_profiles']));
for (const name of [...names, probe]) assert(profile['filament_profiles'].includes(name + '@MINI 0.4'), name);

const probeConfig = await verify(probe, await readFile(single, 'utf8'), {
  temperature: 217,
  filament_max_volumetric_speed: 15,
  first_layer_temperature: 222,
  bed_temperature: 56,
  first_layer_bed_temperature: 57,
  filament_colour: '#4BCDEF',
  filament_notes: 'One\nTwo\nConverted from Bambu Studio profile\nSource: Probe',
  pressure_advance: 'enabled',
  pressure_advance_value: 0.037,
  retract_length: 0.613,
  retract_speed: 27,
  deretract_speed: 21,
  retract_lift: 0.456,
  retract_before_travel: 1.24,
  retract_layer_change: false,
  wipe: false,
});
const cube = path.join(work, 'cube.stl');
await copyFile(new URL('cube.stl', import.meta.url), cube);
const output = path.join(work, 'cube.gcode');
await run(['--load', probeConfig, '--export-gcode', '--no-binary-gcode', '--output', output, cube]);
const gcode = await readFile(output, 'utf8');
const lines = gcode.split(/\r?\n/u);
for (const command of ['M572 S0.037', 'M104 S222', 'M140 S57', 'M104 S217', 'M140 S56',
  '; filament_max_volumetric_speed = 15', '; filament_retract_length = 0.613', '; filament_wipe = 0']) {
  assert(lines.some(line => line === command || line.startsWith(command + ' ')), command);
}
process.stdout.write('Verified sliced temperatures, pressure advance and retraction settings\n');

// Remove one file and confirm the siblings still resolve on fresh launches.
await unlink(probeFile);
for (const [i, name] of names.entries()) {
  await verify(name, await readFile(path.join(user, `filament-${name}.yaml`), 'utf8'), {
    filament_type: types[i],
    temperature: 220 + i,
    filament_vendor: 'Test Maker',
    extrusion_multiplier: 0.97,
    min_fan_speed: 45,
    filament_max_volumetric_speed: 15,
    filament_abrasive: types[i] === 'PA-CF',
  });
}

// Beta1 still returns success when it drops an invalid legacy override.
await writeFile(path.join(user, 'filament-Negative.yaml'), [
  'kind: filament', 'name: Negative', 'id: fc-negative', 'inherits:', '  - Generic PLA',
  'values:', '  temperature: 218', '  filament_retract_length: 0.613', '',
].join('\n'));
const negative = await json(await select('Negative', true));
const config = negative['configuration'];
assert(isObject(config) && isObject(config['filament_settings']));
assert.deepEqual(config['filament_settings']['temperature'], [218]);
assert.notDeepEqual(config['filament_settings']['retract_length'], [0.613]);
process.stdout.write('Confirmed beta1 drops the invalid legacy retraction key\n');
