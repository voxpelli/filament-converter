import { Buffer } from 'node:buffer';
import { text } from 'node:stream/consumers';

import { expect, test } from '@playwright/test';

/**
 * @param {string} type
 * @param {Record<string, unknown>} [settings]
 * @returns {{ name: string, mimeType: string, buffer: Buffer }}
 */
function filament (type, settings = {}) {
  const data = { filament_type: [type], name: `${type} @BBL`, ...settings };
  return { name: `${type}.json`, mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(data)) };
}

test('exports a calibrated YAML and an uncalibrated batch', { tag: '@slicer' }, async ({ page }, testInfo) => {
  await page.goto('/');
  const input = page.locator('#file-upload');
  const button = page.locator('#download-btn');
  const advance = page.locator('#advance');
  await page.locator('input[value="coreone"]').uncheck();
  await input.setInputFiles(filament('PLA', {
    name: 'Probe',
    filament_max_volumetric_speed: 0,
    pressure_advance: '0.99',
    nozzle_temperature: 217,
    nozzle_temperature_initial_layer: 222,
    textured_plate_temp: 56,
    textured_plate_temp_initial_layer: 57,
    filament_notes: 'One\nTwo',
    filament_retraction_length: 0.613,
    filament_retraction_speed: 27,
    filament_deretraction_speed: 21,
    filament_z_hop: 0.456,
    filament_retraction_minimum_travel: 1.24,
    filament_retract_when_changing_layer: false,
    filament_wipe: false,
    default_filament_colour: '#4BCDEF',
  }));
  await expect(button).toContainText('.ini');
  await page.locator('#native').check();
  await expect(page.locator('#pa-group')).not.toHaveClass(/show/u);
  await expect(page.locator('#preview-list')).not.toContainText('0.99');
  await expect(page.locator('#preview-list')).toContainText('15 (capped from unlimited)');
  await advance.fill('-1');
  await expect(button).toBeDisabled();
  await advance.fill('0.037');
  await expect(button).toContainText('.yaml');
  const single = page.waitForEvent('download');
  await button.click();
  const yaml = await single;
  expect(yaml.suggestedFilename()).toBe('filament-FC - Probe.yaml');
  await yaml.saveAs(testInfo.outputPath('native.yaml'));

  await page.locator('button.file-count__clear').click();
  await input.setInputFiles(['PLA', 'PETG', 'ABS', 'ASA', 'TPU', 'PA-CF'].map((type, i) => filament(type, {
    nozzle_temperature: 220 + i,
    filament_max_volumetric_speed: 25,
    pressure_advance: '0.99',
    filament_vendor: 'Test Maker',
    filament_flow_ratio: 0.97,
    fan_min_speed: 45,
  })));
  await expect(advance).toBeHidden();
  await expect(page.locator('#dynamic-notice')).toContainText('hardened nozzle');
  await expect(button).toContainText('6 presets');
  const batch = page.waitForEvent('download');
  await button.click();
  const zip = await batch;
  expect(zip.suggestedFilename()).toBe('prusaslicer-presets.zip');
  await zip.saveAs(testInfo.outputPath('native.zip'));
});

test('unsupported material blocks the whole batch until removed or switched to INI', async ({ page }) => {
  await page.goto('/');
  await page.locator('#native').check();
  await page.locator('input[value="coreone"]').uncheck();
  const input = page.locator('#file-upload');
  await input.setInputFiles(filament('PLA', { pressure_advance: '0.12' }));
  await page.locator('#advance').fill('0.45');
  await input.setInputFiles(filament('UNKNOWN'));
  const button = page.locator('#download-btn');
  await expect(button).toBeDisabled();
  await expect(page.locator('#dynamic-notice')).toContainText('UNKNOWN');
  await page.locator('input[value="ini"]').check();
  await expect(button).toBeEnabled();
  await page.locator('#native').check();
  await page.getByLabel('Remove FC - UNKNOWN BBL').click();
  await expect(page.locator('#advance')).toHaveValue('');
  const pending = page.waitForEvent('download');
  await button.click();
  const download = await pending;
  const yaml = await text(await download.createReadStream());
  expect(yaml).not.toContain('pressure_advance');
  expect(yaml).not.toContain('start_filament_gcode');
});
