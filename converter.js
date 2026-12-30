import { createChild } from '@voxpelli/dom-utils';
import { guardedArrayIncludes, typedObjectKeys } from '@voxpelli/typed-utils';

import { FIRMWARE_TYPES, mergeProfiles, PRINTER_TARGETS } from './lib/converter.js';
import { zipPresets } from './lib/native.js';
import { createImporter, createPreview } from './lib/profiles.js';

/** @import { ConvertedProfile, FirmwareType, PrinterTarget } from './lib/converter.js' */
/** @import { ImportedProfile, PreviewState } from './lib/profiles.js' */

/**
 * @param {string} id
 * @returns {HTMLElement}
 */
function requireElement (id) {
  const element = document.querySelector(`#${id}`);
  if (!(element instanceof HTMLElement)) throw new Error(`Missing #${id}`);
  return element;
}

/**
 * @param {string} id
 * @param {string} type
 * @returns {HTMLInputElement}
 */
function requireInput (id, type) {
  const input = requireElement(id);
  if (!(input instanceof HTMLInputElement) || input.type !== type) {
    throw new TypeError(`Expected ${type} input #${id}`);
  }
  return input;
}

const fileUpload = requireInput('file-upload', 'file');
const native = requireInput('native', 'radio');
const advance = requireInput('advance', 'number');
const calibration = requireElement('calibration');
const nativeHelp = requireElement('native-help');
const downloadBtn = requireElement('download-btn');
if (!(downloadBtn instanceof HTMLButtonElement)) {
  throw new TypeError('Expected a download button');
}

const inputs = [...document.querySelectorAll('input')];
const printerCheckboxes = inputs.filter(input => input.name === 'printer' && input.type === 'checkbox');
const firmwareRadios = inputs.filter(input => input.name === 'firmware' && input.type === 'radio');
const previewSection = requireElement('preview-section');
const previewListEl = requireElement('preview-list');
const dynamicNotice = requireElement('dynamic-notice');
const fileCountEl = requireElement('file-count');
const paGroup = requireElement('pa-group');
const dropZone = requireElement('drop-zone');
const profileChipsEl = requireElement('profile-chips');

/** @type {ImportedProfile[]} */
let profiles = [];
/** @type {PreviewState | undefined} */
let preview;
/** @type {string[]} */
let skippedFiles = [];

/** @returns {PrinterTarget[]} */
function getSelectedPrinters () {
  /** @type {PrinterTarget[]} */
  const selected = [];
  for (const { checked, value } of printerCheckboxes) {
    if (!checked) continue;
    if (!guardedArrayIncludes(PRINTER_TARGETS, value)) {
      throw new TypeError('Unsupported printer target');
    }
    selected.push(value);
  }
  return selected;
}

/** @returns {FirmwareType} */
function getSelectedFirmware () {
  const value = firmwareRadios.find(input => input.checked)?.value;
  if (!guardedArrayIncludes(FIRMWARE_TYPES, value)) {
    throw new TypeError('Select a supported firmware');
  }
  return value;
}

const importer = createImporter((incoming, skipped) => {
  if (incoming.length) advance.value = '';
  skippedFiles = skipped;
  profiles = mergeProfiles(profiles, incoming);
  if (profiles.length) processAll();

  if (incoming.length) {
    // Brief cloudberry border flash — acknowledges receipt
    dropZone.classList.add('drop-zone--received');
    setTimeout(() => { dropZone.classList.remove('drop-zone--received'); }, 600);
  } else if (!profiles.length) {
    fileCountEl.textContent = `Skipped ${skippedFiles.join(', ')}`;
  }
});

/** @param {File[]} files */
async function handleFiles (files) {
  try {
    await importer.add(files);
  } catch (err) {
    fileCountEl.textContent = err instanceof Error ? err.message : 'Could not load profiles';
  }
}

fileUpload.addEventListener('change', async () => {
  const files = [...(fileUpload.files ?? [])];
  fileUpload.value = '';
  await handleFiles(files);
});

// Drag-and-drop with depth counter to avoid child-element flicker
let dragDepth = 0;

dropZone.addEventListener('dragenter', (event) => {
  event.preventDefault();
  dragDepth++;
  dropZone.classList.add('drop-zone--active');
});

dropZone.addEventListener('dragover', (event) => {
  event.preventDefault();
});

dropZone.addEventListener('dragleave', () => {
  dragDepth--;
  if (dragDepth === 0) {
    dropZone.classList.remove('drop-zone--active');
  }
});

dropZone.addEventListener('drop', async (event) => {
  event.preventDefault();
  dragDepth = 0;
  dropZone.classList.remove('drop-zone--active');
  const files = [...(event.dataTransfer?.files ?? [])];
  await handleFiles(files);
});

// Keyboard shortcut: Cmd/Ctrl+O opens file picker (native app feel)
document.addEventListener('keydown', (event) => {
  if ((event.metaKey || event.ctrlKey) && event.key === 'o') {
    event.preventDefault();
    fileUpload.click();
  }
});

// Restore saved radio preferences (progressive — silent no-op if storage is unavailable)
try {
  const savedPrinters = localStorage.getItem('fc:printers');
  const savedFirmware = localStorage.getItem('fc:firmware');
  if (savedPrinters) {
    const values = savedPrinters.split(',');
    const saved = printerCheckboxes.filter(({ value }) =>
      guardedArrayIncludes(PRINTER_TARGETS, value) && values.includes(value));
    // Keep the HTML defaults if every saved target has been retired.
    if (saved.length) {
      for (const input of printerCheckboxes) input.checked = saved.includes(input);
    }
  }
  if (guardedArrayIncludes(FIRMWARE_TYPES, savedFirmware)) {
    const match = firmwareRadios.find(input => input.value === savedFirmware);
    if (match) match.checked = true;
  }
} catch { /* localStorage unavailable — use defaults */ }

// Re-process on printer or firmware change, persist selection
for (const cb of printerCheckboxes) {
  cb.addEventListener('change', () => {
    // Enforce at least one checked
    if (!printerCheckboxes.some(input => input.checked)) {
      cb.checked = true;
      return;
    }
    advance.value = '';
    try { localStorage.setItem('fc:printers', getSelectedPrinters().join(',')); } catch { /* */ }
    if (profiles.length) processAll();
  });
}
for (const r of firmwareRadios) {
  r.addEventListener('change', () => {
    try { localStorage.setItem('fc:firmware', getSelectedFirmware()); } catch { /* */ }
    if (profiles.length) processAll();
  });
}

for (const input of inputs.filter(item => item.name === 'format')) {
  input.addEventListener('change', () => {
    advance.value = '';
    nativeHelp.hidden = !native.checked;
    if (profiles.length) processAll();
    else resetPreview();
  });
}

advance.addEventListener('input', () => { processAll(); });

function resetPreview () {
  preview = undefined;
  previewSection.classList.remove('show');
  profileChipsEl.replaceChildren();
  previewListEl.replaceChildren();
  dynamicNotice.replaceChildren();
  paGroup.classList.remove('show');
  downloadBtn.setAttribute('disabled', '');
  downloadBtn.classList.remove('btn--confirmed');
  downloadBtn.textContent = native.checked ? 'Download PrusaSlicer presets' : 'Download PrusaSlicer .ini';
}

function clearAll () {
  importer.clear();
  advance.value = '';
  calibration.hidden = true;
  profiles = [];
  skippedFiles = [];
  resetPreview();
  fileCountEl.textContent = '';
  fileUpload.value = '';
  document.title = 'Filament Converter: Bambu to PrusaSlicer';
}

/** @param {string} filename */
function removeProfile (filename) {
  profiles = profiles.filter(profile => profile.filename !== filename);
  if (!profiles.length) {
    clearAll();
    return;
  }
  skippedFiles = [];
  processAll();
}

/** @param {string} [selected] */
function processAll (selected = preview?.active.filename) {
  resetPreview();

  try {
    const targets = getSelectedPrinters();
    calibration.hidden = !native.checked || profiles.length !== 1 || targets.length !== 1;
    /** @type {{ useYaml: boolean, calibrated?: number }} */
    const options = { useYaml: native.checked };
    if (!calibration.hidden && (advance.value || advance.validity.badInput)) {
      options.calibrated = advance.valueAsNumber;
    }
    preview = createPreview(profiles, selected, targets, getSelectedFirmware(), options);
  } catch (err) {
    fileCountEl.textContent = err instanceof Error ? err.message : 'Could not convert profiles';
    return;
  }
  if (!preview) {
    fileCountEl.textContent = 'Select a printer target';
    return;
  }

  if (!native.checked && preview.entries.some(entry => entry.converted._pressureAdvance)) {
    paGroup.classList.add('show');
  }

  const firstName = preview.active.converted.name;
  let countText = profiles.length === 1
    ? `1 profile loaded: ${firstName}`
    : `${profiles.length} profiles loaded`;

  if (skippedFiles.length) countText += ` — Skipped ${skippedFiles.join(', ')}. Loaded profiles remain available.`;
  fileCountEl.textContent = countText;
  const clearLink = document.createElement('button');
  clearLink.type = 'button';
  clearLink.className = 'file-count__clear';
  clearLink.textContent = 'clear';
  clearLink.addEventListener('click', clearAll);
  fileCountEl.append(' \u2014 ', clearLink);

  renderPreview(preview);
  previewSection.classList.add('show');
  if (preview.output.kind !== 'blocked') downloadBtn.removeAttribute('disabled');
  downloadBtn.textContent = downloadLabel(preview);

  // Update tab title to reflect loaded state
  document.title = profiles.length === 1
    ? `${firstName} \u2014 Filament Transcriber`
    : `${profiles.length} profiles \u2014 Filament Transcriber`;
}

/**
 * @typedef PreviewGroup
 * @property {string} title
 * @property {Partial<Record<keyof ConvertedProfile, string>>} fields
 */

/** @param {PreviewState} state */
function renderPreview (state) {
  previewListEl.replaceChildren();
  profileChipsEl.replaceChildren();

  if (state.entries.length > 1) {
    for (const entry of state.entries) {
      const chip = document.createElement('button');
      chip.className = `profile-chip${entry === state.active ? ' profile-chip--active' : ''}`;
      chip.type = 'button';

      const { converted, filename } = entry;
      const colour = converted.filament_colour;
      if (colour && /^#[\da-f]{6}$/i.test(colour)) {
        const swatch = document.createElement('span');
        swatch.className = 'color-swatch';
        swatch.style.backgroundColor = colour;
        chip.append(swatch);
      }

      const chipName = converted.name;
      chip.append(chipName);

      const removeBtn = document.createElement('span');
      removeBtn.className = 'profile-chip__remove';
      removeBtn.textContent = '\u00D7';
      removeBtn.setAttribute('role', 'button');
      removeBtn.setAttribute('aria-label', `Remove ${chipName}`);
      removeBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        removeProfile(filename);
      });
      chip.append(removeBtn);

      chip.addEventListener('click', () => {
        if (!preview || !preview.entries.includes(entry)) return;
        preview = { ...preview, active: entry };
        renderPreview(preview);
      });

      profileChipsEl.append(chip);
    }
  }

  const active = state.active.converted;

  /** @type {PreviewGroup[]} */
  const groups = [
    {
      title: 'Material',
      fields: {
        filament_type: 'Type',
        filament_vendor: 'Vendor',
        filament_density: 'Density (g/cm\u00B3)',
        extrusion_multiplier: 'Flow Ratio',
      },
    },
    {
      title: 'Temperatures',
      fields: {
        first_layer_temperature: '1st Layer Nozzle (\u00B0C)',
        temperature: 'Other Layers (\u00B0C)',
        first_layer_bed_temperature: '1st Layer Bed (\u00B0C)',
        bed_temperature: 'Other Layers Bed (\u00B0C)',
        chamber_temperature: 'Chamber (\u00B0C)',
      },
    },
    {
      title: 'Cooling',
      fields: {
        fan_always_on: 'Fan Always On',
        min_fan_speed: 'Min Fan (%)',
        max_fan_speed: 'Max Fan (%)',
        bridge_fan_speed: 'Bridge Fan (%)',
        disable_fan_first_layers: 'Fan Off Layers',
        full_fan_speed_layer: 'Full Fan Layer',
      },
    },
    {
      title: 'Retraction',
      fields: {
        filament_retract_length: 'Length (mm)',
        filament_retract_speed: 'Speed (mm/s)',
        filament_deretract_speed: 'Deretract (mm/s)',
        filament_retract_lift: 'Z-Hop (mm)',
      },
    },
    {
      title: 'Motion',
      fields: {
        filament_max_volumetric_speed: 'Max Vol. (mm\u00B3/s)',
        min_print_speed: 'Min Speed (mm/s)',
        _pressureAdvance: 'Pressure Advance',
      },
    },
  ];

  const nativeLimit = active._rawMVS === 0 ? 'no filament limit' : `native ${active._rawMVS} mm³/s`;
  for (const group of groups) {
    const keys = typedObjectKeys(group.fields);
    const hasValues = keys.some((k) => active[k] !== undefined && active[k] !== '');
    if (!hasValues) continue;

    createChild(previewListEl, 'h3', undefined, group.title);

    const dl = document.createElement('dl');
    for (const key of keys) {
      if (key === '_pressureAdvance' && state.output.kind !== 'ini') continue;
      const label = group.fields[key];
      if (label === undefined) continue;
      const val = active[key];
      if (val === undefined || val === '') continue;

      let displayValue = String(val);
      if (key === 'filament_max_volumetric_speed') {
        if (active._wasCapped) displayValue = `${val} (capped from ${active._rawMVS || 'unlimited'})`;
        else if (active._rawMVS === 0) displayValue = 'No filament limit';
      }

      createChild(dl, 'dt', undefined, label);
      const dd = createChild(dl, 'dd');

      // Colour swatch next to filament type
      if (key === 'filament_type' && active.filament_colour && /^#[\da-f]{6}$/i.test(active.filament_colour)) {
        const swatch = document.createElement('span');
        swatch.className = 'color-swatch';
        swatch.style.backgroundColor = active.filament_colour;
        dd.append(swatch);
      }

      dd.append(displayValue);
    }
    previewListEl.append(dl);
  }

  // Dynamic notice — built via DOM API (no innerHTML with interpolated data)
  dynamicNotice.textContent = '';

  if (state.output.kind === 'blocked') {
    dynamicNotice.textContent = state.output.message;
    return;
  }
  if (state.both) {
    const strong = document.createElement('strong');
    strong.textContent = 'Both targets selected:';
    const marker = state.output.kind === 'ini' ? '@' : '';
    dynamicNotice.append(strong, ` ${marker}NORMAL (capped at 15 mm\u00B3/s) and ${marker}HIGH (${nativeLimit}) variants will be exported.`);
    dynamicNotice.classList.remove('high-flow');
  } else if (state.target === 'standard') {
    const strong = document.createElement('strong');
    strong.textContent = 'Constraint Applied:';
    dynamicNotice.append(strong, ' Volumetric speed capped at 15 mm\u00B3/s for normal-flow hardware.');
    dynamicNotice.classList.remove('high-flow');
  } else {
    const strong = document.createElement('strong');
    strong.textContent = 'High Flow:';
    dynamicNotice.append(strong, ` Using ${nativeLimit}.`);
    dynamicNotice.classList.add('high-flow');
  }

  if (active._needsHardenedNozzle) {
    const strong = document.createElement('strong');
    strong.textContent = 'Note:';
    dynamicNotice.append(document.createElement('br'), strong, ' This filament requires a hardened nozzle (HRC \u2265 40).');
  }

  if (state.output.kind === 'native') {
    for (const { converted } of state.entries) {
      if (converted.filament_type.toUpperCase() === 'PA-CF') {
        dynamicNotice.append(document.createElement('br'), `${converted.name} requires a hardened nozzle of at least 0.4 mm.`);
      }
      if (Math.max(Number(converted.temperature), Number(converted.first_layer_temperature)) > 280 ||
          Math.max(Number(converted.bed_temperature), Number(converted.first_layer_bed_temperature)) > 100) {
        dynamicNotice.append(document.createElement('br'), `${converted.name} exceeds MINI+ temperature limits. Check hardware compatibility.`);
      }
    }
  } else if (state.entries.length > 1) {
    const strong = document.createElement('strong');
    strong.textContent = `${state.entries.length} profiles`;
    dynamicNotice.append(document.createElement('br'), strong, ' will be bundled into a single .ini file for import.');
  }
}

/**
 * @param {PreviewState} state
 * @returns {string}
 */
function downloadLabel (state) {
  if (state.output.kind === 'blocked') return 'Check profile settings';
  if (state.output.kind === 'native') {
    return state.total === 1 ? 'Download PrusaSlicer .yaml' : `Download ${state.total} presets as .zip`;
  }
  return state.total === 1
    ? 'Download PrusaSlicer .ini'
    : `Download ${state.total} profiles as bundled .ini`;
}

downloadBtn.addEventListener('click', () => {
  if (!preview || preview.output.kind === 'blocked') return;
  const { output } = preview;
  let blob;
  let filename;
  if (output.kind === 'ini') {
    blob = new Blob([output.ini], { type: 'text/plain' });
    filename = output.filename;
  } else if (output.files.length === 1 && output.files[0]) {
    blob = new Blob([output.files[0].yaml], { type: 'application/yaml' });
    filename = output.files[0].filename;
  } else {
    blob = new Blob([new Uint8Array(zipPresets(output.files))], { type: 'application/zip' });
    filename = 'prusaslicer-presets.zip';
  }
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;

  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => { URL.revokeObjectURL(url); }, 1000);

  const downloaded = preview;
  downloadBtn.textContent = 'Downloaded!';
  downloadBtn.classList.add('btn--confirmed');
  setTimeout(() => {
    if (preview?.entries === downloaded.entries) downloadBtn.textContent = downloadLabel(downloaded);
    downloadBtn.classList.remove('btn--confirmed');
  }, 2000);
});

// eslint-disable-next-line no-console
console.log('%cFilament Transcriber', 'font-weight:bold', '\u2014 Bambu \u2192 Prusa, no data leaves your browser. Source: view-source:');
