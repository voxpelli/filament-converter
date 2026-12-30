import { Buffer } from 'node:buffer';
import { text } from 'node:stream/consumers';

import { expect, test } from '@playwright/test';

/**
 * @param {string} name
 * @param {unknown} data
 * @returns {{ name: string, mimeType: string, buffer: Buffer }}
 */
function profile (name, data) {
  return { name, mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(data)) };
}

test('only the last valid file per name reaches the download', async ({ page }) => {
  await page.goto('/');
  const input = page.locator('#file-upload');
  const status = page.locator('#file-count');
  const downloadButton = page.locator('#download-btn');

  await input.setInputFiles(profile('empty.json', {}));
  await expect(status).toContainText('Skipped empty.json');
  await expect(downloadButton).toBeDisabled();

  await input.setInputFiles([
    profile('a.json', { name: 'Old', filament_type: 'PLA' }),
    profile('bad.json', { type: 'machine', filament_type: 'PLA' }),
    profile('b.json', { name: 'Other', filament_type: ['ASA'] }),
    profile('a.json', { name: 'Latest', filament_type: ['PETG'] }),
  ]);
  await expect(status).toContainText('2 profiles loaded');
  await expect(status).toContainText('Skipped bad.json');

  await input.setInputFiles(profile('a.json', { filament_type: 'PLA', pressure_advance: '0.2x' }));
  await expect(status).toContainText('a.json (Invalid pressure_advance)');
  await expect(input).toHaveValue('');

  const pending = page.waitForEvent('download');
  await downloadButton.click();
  const download = await pending;
  const ini = await text(await download.createReadStream());
  expect(ini.match(/^\[filament:.*\]$/gm)).toEqual([
    '[filament:Latest @NORMAL]',
    '[filament:Other @NORMAL]',
    '[filament:Latest @HIGH]',
    '[filament:Other @HIGH]',
  ]);

  await input.setInputFiles(profile('a.json', { name: 'Corrected', filament_type: 'PLA' }));
  await expect(status).not.toContainText('Skipped');
  await expect(page.locator('#profile-chips')).toContainText('Corrected');
});

test('serves native modules and a local vendor bundle', async ({ page, request }, testInfo) => {
  const reload = testInfo.project.name === 'dev' ? page.waitForRequest('**/esbuild') : undefined;
  const [vendor, app] = await Promise.all([
    page.waitForResponse('**/vendor.js'),
    page.waitForResponse('**/lib/converter.js'),
    page.goto('/'),
  ]);
  expect(vendor.ok()).toBe(true);
  expect(await app.text()).toContain("from '@voxpelli/typed-utils'");
  if (reload) {
    const stream = await reload;
    expect(stream.resourceType()).toBe('eventsource');
  } else {
    expect(await page.content()).not.toContain('new EventSource');
  }
  const manifest = await request.get('/package.json');
  expect(manifest.status()).toBe(404);
});

test('retired preferences keep defaults and a hardware change updates the actual download', { tag: '@slicer' }, async ({ page }, testInfo) => {
  await page.addInitScript(() => {
    globalThis.localStorage.setItem('fc:printers', 'retired');
    globalThis.localStorage.setItem('fc:firmware', 'retired');
  });
  await page.goto('/');
  const standard = page.locator('input[value="standard"]');
  await expect(standard).toBeChecked();
  await expect(page.locator('input[value="coreone"]')).toBeChecked();
  await expect(page.locator('input[value="marlin"]')).toBeChecked();
  await page.locator('#file-upload').setInputFiles(profile('a.json', {
    name: 'Fast', filament_type: ' ASA ', pressure_advance: '0.2', filament_max_volumetric_speed: 25,
  }));
  await expect(page.locator('#preview-list')).toContainText('15 (capped from 25)');
  await standard.uncheck();
  await page.locator('input[value="klipper"]').check();
  await expect(page.locator('#preview-list')).not.toContainText('capped from');
  const pending = page.waitForEvent('download');
  await page.locator('#download-btn').click();
  const download = await pending;
  await download.saveAs(testInfo.outputPath('single.ini'));
  expect(download.suggestedFilename()).toBe('a_prusaslicer.ini');
  const ini = await text(await download.createReadStream());
  expect(ini).toContain('[filament:Fast]');
  expect(ini).toContain('filament_max_volumetric_speed = 25');
  expect(ini).toContain('fan_always_on = 0');
  expect(ini).toContain('SET_PRESSURE_ADVANCE ADVANCE=0.2');
  expect(ini).not.toContain('M900');
});

test('an unlimited source gets a cap only on normal flow', async ({ page }) => {
  await page.goto('/');
  await page.locator('#file-upload').setInputFiles(profile('slow.json', {
    filament_type: 'PLA', filament_max_volumetric_speed: 0,
  }));
  await expect(page.locator('#dynamic-notice')).toContainText('HIGH (no filament limit)');
  await page.locator('input[value="standard"]').uncheck();
  await expect(page.locator('#preview-list')).toContainText('No filament limit');
  await expect(page.locator('#dynamic-notice')).toContainText('Using no filament limit');
});

test('removing an earlier chip preserves the selected material and clearing disables download', async ({ page }) => {
  await page.goto('/');
  await page.locator('#file-upload').setInputFiles([
    profile('a.json', { name: 'First', filament_type: 'PLA' }),
    profile('b.json', { name: 'Second', filament_type: 'ASA' }),
    profile('c.json', { name: 'Third', filament_type: 'PETG' }),
  ]);
  await page.locator('.profile-chip').filter({ hasText: 'Second' }).click();
  await page.getByLabel('Remove First').click();
  await expect(page.locator('.profile-chip--active')).toContainText('Second');
  await expect(page.locator('#preview-list')).toContainText('ASA');
  await page.locator('.file-count__clear').click();
  await expect(page.locator('#download-btn')).toBeDisabled();
  // The collapsed grid retains its border box during and after the transition.
  await expect(page.locator('#preview-section')).toHaveCSS('opacity', '0');
  await expect(page.locator('#preview-list')).toBeEmpty();
  await expect(page.locator('#profile-chips')).toBeEmpty();
  await expect(page.locator('#dynamic-notice')).toBeEmpty();
});

test('downloads distinct INI sections and keeps the previous profile after malformed settings', { tag: '@slicer' }, async ({ page }, testInfo) => {
  await page.goto('/');
  const input = page.locator('#file-upload');
  const status = page.locator('#file-count');
  await input.setInputFiles([
    profile('red.json', {
      filament_type: 'PLA',
      nozzle_temperature: 211,
      filament_max_volumetric_speed: 25,
      pressure_advance: '0.03',
      filament_flow_ratio: '0.96',
      filament_retraction_length: '0.8',
      filament_z_hop: '0.4',
      filament_wipe: true,
      filament_vendor: 'Example',
      default_filament_colour: '#CC0022',
    }),
    profile('blue.json', { filament_type: 'ASA', name: 'RED', nozzle_temperature: 260, chamber_temperatures: 45 }),
    profile('green.json', { filament_type: 'PETG', filament_max_volumetric_speed: 0 }),
  ]);
  await expect(status).toContainText('3 profiles loaded');
  await expect(page.locator('#profile-chips')).toContainText('RED (2)');
  await input.setInputFiles([
    profile('red.json', { filament_type: 'PLA', nozzle_temperature: ['bad'] }),
    profile('blue.json', { filament_type: 'ASA', filament_flow_ratio: false }),
    profile('green.json', { filament_type: 'PETG', filament_wipe: ['yes'] }),
  ]);
  await expect(status).toContainText('red.json (Invalid nozzle_temperature)');
  await expect(status).toContainText('blue.json (Invalid filament_flow_ratio)');
  await expect(status).toContainText('green.json (Invalid filament_wipe)');
  const pending = page.waitForEvent('download');
  await page.locator('#download-btn').click();
  const download = await pending;
  await download.saveAs(testInfo.outputPath('bundle.ini'));
  const ini = await text(await download.createReadStream());
  expect(ini.match(/^\[filament:.*\]$/gmu)).toEqual([
    '[filament:red @NORMAL]', '[filament:RED (2) @NORMAL]', '[filament:green @NORMAL]',
    '[filament:red @HIGH]', '[filament:RED (2) @HIGH]', '[filament:green @HIGH]',
  ]);
  expect(ini.match(/^filament_max_volumetric_speed = .*$/gmu)).toEqual(
    [15, 15, 15, 25, 15, 0].map(value => `filament_max_volumetric_speed = ${value}`));
  expect(ini.match(/^temperature = .*$/gmu)).toEqual([
    'temperature = 211', 'temperature = 260', 'temperature = 210',
    'temperature = 211', 'temperature = 260', 'temperature = 210',
  ]);
});
