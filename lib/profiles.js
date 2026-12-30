import { convertProfile, extractValue, generateBundle, parseProfile, uniqueProfileNames } from './converter.js';

/** @import { ConvertedProfile, FirmwareType, PrinterTarget } from './converter.js' */

/**
 * @typedef ImportedProfile
 * @property {string} filename
 * @property {Record<string, unknown>} rawConfig
 */

/**
 * @typedef PreviewEntry
 * @property {string} filename
 * @property {ConvertedProfile} converted
 */

/**
 * @typedef PreviewState
 * @property {PreviewEntry[]} entries
 * @property {PreviewEntry} active
 * @property {PrinterTarget} target
 * @property {boolean} both
 * @property {number} total
 * @property {string} ini
 * @property {string} downloadName
 */

/**
 * Convert each profile once per target. The first target supplies the preview.
 * Only the export copies need suffixes when both targets are selected.
 *
 * @param {ImportedProfile[]} profiles
 * @param {string | undefined} selected
 * @param {PrinterTarget[]} printers
 * @param {FirmwareType} firmware
 * @returns {PreviewState | undefined}
 */
export function createPreview (profiles, selected, printers, firmware) {
  const [target] = printers;
  if (!target || !profiles.length) return;

  const both = printers.length > 1;
  // Resolve names once so preview chips and both target variants agree.
  const names = uniqueProfileNames(profiles.map(({ filename, rawConfig }) => {
    const name = extractValue(rawConfig, 'name');
    return name.trim() ? name : filename;
  }));
  /** @type {PreviewEntry[]} */
  const entries = [];
  /** @type {ConvertedProfile[]} */
  const bundle = [];
  for (const printer of printers) {
    const suffix = printer === 'standard' ? ' @NORMAL' : ' @HIGH';
    for (const [index, { filename, rawConfig }] of profiles.entries()) {
      const converted = convertProfile(rawConfig, printer);
      converted.name = names[index] ?? converted.name;
      if (printer === target) entries.push({ filename, converted });
      bundle.push(both ? { ...converted, name: converted.name + suffix } : converted);
    }
  }

  const active = entries.find(entry => entry.filename === selected) ?? entries[0];
  if (!active) return;

  return {
    entries,
    active,
    target,
    both,
    total: bundle.length,
    ini: generateBundle(bundle, firmware),
    downloadName: entries.length === 1
      ? `${active.filename}_prusaslicer.ini`
      : 'bambu_filaments_prusaslicer.ini',
  };
}

/** @typedef {Pick<File, 'name' | 'text'>} ProfileFile */

/**
 * Read immediately but commit complete batches in selection order.
 * Clearing starts a new queue so an old read cannot block or repopulate it.
 *
 * @param {(incoming: ImportedProfile[], skipped: string[]) => void} accept
 * @returns {{ add: (files: ProfileFile[]) => Promise<void>, clear: () => void }}
 */
export function createImporter (accept) {
  let generation = 0;
  let tail = Promise.resolve();

  /** @param {ProfileFile[]} files */
  async function add (files) {
    if (!files.length) return;
    const batch = generation;
    const results = Promise.allSettled(files.map(async file => ({
      filename: file.name.replace(/\.json$/i, ''),
      rawConfig: parseProfile(await file.text()),
    })));

    const previous = tail;
    // Reserve our place before awaiting either the files or the previous batch.
    /** @type {PromiseWithResolvers<void>} */
    const done = Promise.withResolvers();
    tail = done.promise;
    try {
      await previous;
      const settled = await results;
      if (batch !== generation) return;

      /** @type {ImportedProfile[]} */
      const incoming = [];
      /** @type {string[]} */
      const skipped = [];
      for (const [index, result] of settled.entries()) {
        if (result.status === 'fulfilled') {
          incoming.push(result.value);
        } else {
          const reason = result.reason instanceof TypeError ? result.reason.message : 'unreadable file or invalid JSON';
          const name = files[index]?.name ?? 'Unknown file';
          skipped.push(`${name} (${reason})`);
        }
      }
      accept(incoming, skipped);
    } finally {
      done.resolve();
    }
  }

  function clear () {
    generation++;
    tail = Promise.resolve();
  }

  return { add, clear };
}
