// Generated from src/code.js. Run npm run build after edits.
/* global figma, __html__ */
// Figma sandbox: all document access stays here; image processing lives in the UI.
(function () {
  'use strict';
  const MAX_EDGE = 2048;
  const MAX_BYTES = 24 * 1024 * 1024;
  const MAX_TOTAL_BYTES = 96 * 1024 * 1024;
  const MAX_BATCH = 12;
  const DATA_KEY = 'pixelLab';
  const DATA_VERSION = 2;
  const EFFECTS = ['ascii', 'bayer', 'halftone'];
  let importing = false;
  let applying = false;
  let monoFont = null;
  // A bounded in-memory registry prevents stale UI/source IDs from targeting other nodes.
  // sourceHash is the image the effect was computed from; it is stored with every result.
  const sources = new Map();
  const send = message => figma.ui.postMessage(message);
  const errorText = err => err instanceof Error ? err.message : String(err);

  figma.showUI(__html__, { width: 780, height: 620, themeColors: true, title: 'Pixel Lab' });
  figma.root.setRelaunchData({ open: '' });

  // A layer can be edited in place when its visible content comes only from its own fills:
  // no children (they would be drawn on top of the new fill), no rotation (the export is
  // axis-aligned) and not text or lines.
  function canReplace(node) {
    if (!node || node.removed || !('fills' in node) || node.fills === figma.mixed) return false;
    if (['TEXT', 'LINE', 'SLICE', 'STICKY', 'CONNECTOR', 'SHAPE_WITH_TEXT'].includes(node.type)) return false;
    if ('children' in node && node.children.length > 0) return false;
    if ('rotation' in node && Math.abs(node.rotation || 0) > 0.01) return false;
    return 'width' in node && node.width >= 1 && node.height >= 1;
  }
  function exportable(node) {
    const box = node && node.absoluteBoundingBox;
    return !!(node && 'exportAsync' in node && box && box.width >= 1 && box.height >= 1);
  }

  // Pixel Lab results keep their source image as a hidden fill and their settings as plugin
  // data, so they can be edited again from the original instead of stacking effects.
  // Fill layout of an in-place edit: [...original fills (hidden), source (hidden), effect].
  function readData(node) {
    if (!node || typeof node.getPluginData !== 'function') return null;
    try {
      const data = JSON.parse(node.getPluginData(DATA_KEY) || 'null');
      return data && data.version === DATA_VERSION && typeof data.sourceHash === 'string' ? data : null;
    } catch (err) { return null; }
  }
  function editState(node) {
    const data = readData(node);
    if (!data || !('fills' in node) || node.fills === figma.mixed) return null;
    const fills = node.fills;
    const sourceIndex = fills.findIndex(f => f.type === 'IMAGE' && f.imageHash === data.sourceHash);
    if (sourceIndex < 0) return null;
    const originals = Array.isArray(data.originalVisible) ? data.originalVisible : null;
    const restorable = data.mode === 'replace' && !!originals && sourceIndex === originals.length;
    return { data, fills, sourceIndex, restorable };
  }
  function writeData(node, data) {
    node.setPluginData(DATA_KEY, JSON.stringify(Object.assign({ version: DATA_VERSION }, data)));
    node.setRelaunchData({ open: '' });
  }
  // Settings come from the UI and are only stored, never interpreted here: keep them small and flat.
  function cleanSettings(settings) {
    if (!settings || typeof settings !== 'object' || Array.isArray(settings)) return null;
    const out = {};
    for (const key of Object.keys(settings).slice(0, 40)) {
      const value = settings[key];
      if (['number', 'boolean'].includes(typeof value) || (typeof value === 'string' && value.length <= 64)) out[key] = value;
    }
    return out;
  }
  const hiddenImage = hash => ({ type: 'IMAGE', imageHash: hash, scaleMode: 'FILL', visible: false });

  function reportSelection() {
    const selection = figma.currentPage.selection;
    const valid = selection.length >= 1 && selection.length <= MAX_BATCH && selection.every(exportable);
    const node = selection.length === 1 ? selection[0] : null;
    const state = node ? editState(node) : null;
    send({ type: 'selection', valid, count: selection.length, max: MAX_BATCH,
      name: node ? node.name : '', id: node ? node.id : null,
      ids: selection.slice(0, MAX_BATCH).map(n => n.id),
      replaceable: valid && selection.some(canReplace), edited: !!state });
  }

  async function sourceFor(node, scale) {
    const state = editState(node);
    if (state) {
      const image = figma.getImageByHash(state.data.sourceHash);
      const bytes = image ? await image.getBytesAsync() : null;
      if (bytes && bytes.length) return { bytes, sourceHash: state.data.sourceHash, state };
    }
    const bytes = await node.exportAsync({ format: 'PNG', constraint: { type: 'SCALE', value: scale },
      contentsOnly: true, useAbsoluteBounds: true, colorProfile: 'SRGB' });
    if (bytes.length > MAX_BYTES) throw new Error('“' + node.name + '” is too large. Use a smaller layer or frame.');
    return { bytes, sourceHash: figma.createImage(bytes).hash, state: null };
  }

  async function importSelection() {
    if (importing) return;
    importing = true;
    try {
      const selection = figma.currentPage.selection.slice();
      if (selection.length < 1) throw new Error('Select an image, layer or frame in Figma.');
      if (selection.length > MAX_BATCH) throw new Error('Select up to ' + MAX_BATCH + ' layers at a time.');
      const bad = selection.find(node => !exportable(node));
      if (bad) throw new Error('“' + bad.name + '” can’t be exported as an image. Select visible layers or frames.');
      const pageId = figma.currentPage.id;
      const items = [];
      let total = 0;
      for (const node of selection) {
        const box = node.absoluteBoundingBox;
        // Use axis-aligned bounds so rotated layers and the exported PNG agree.
        const scale = Math.min(1, MAX_EDGE / Math.max(box.width, box.height));
        const source = await sourceFor(node, scale);
        if (node.removed) throw new Error('A selected layer was deleted. Select again.');
        total += source.bytes.length;
        if (total > MAX_TOTAL_BYTES) throw new Error('The selection is too large. Select fewer or smaller layers.');
        sources.set(node.id, { pageId, width: box.width, height: box.height, sourceHash: source.sourceHash });
        if (sources.size > MAX_BATCH * 4) sources.delete(sources.keys().next().value);
        const state = source.state;
        items.push({ bytes: source.bytes, name: node.name, sourceId: node.id,
          logicalWidth: box.width, logicalHeight: box.height,
          reduced: !state && scale < 1, replaceable: canReplace(node),
          edited: !!state, restorable: !!(state && state.restorable),
          settings: state && state.data.settings ? state.data.settings : null,
          output: state && state.data.output === 'vector' ? 'vector' : 'image' });
      }
      send({ type: 'images', pageId, items });
    } catch (err) {
      send({ type: 'error', operation: 'import', message: errorText(err) });
    } finally {
      importing = false;
      send({ type: 'import-complete' });
    }
  }

  function decodePngBytes(value, width, height) {
    if (!(value instanceof Uint8Array) && !Array.isArray(value)) throw new Error('Invalid PNG data.');
    if (value.length < 24 || value.length > MAX_BYTES) throw new Error('Invalid PNG size.');
    if (Array.isArray(value) && value.some(v => !Number.isInteger(v) || v < 0 || v > 255)) {
      throw new Error('Invalid PNG bytes.');
    }
    const bytes = new Uint8Array(value);
    const signature = [137, 80, 78, 71, 13, 10, 26, 10];
    if (!signature.every((v, i) => bytes[i] === v)) throw new Error('Only PNG output can be applied.');
    if ([73, 72, 68, 82].some((v, i) => bytes[12 + i] !== v)) throw new Error('Invalid PNG header.');
    const numberAt = i => ((bytes[i] * 16777216) + (bytes[i + 1] << 16) + (bytes[i + 2] << 8) + bytes[i + 3]);
    if (width !== undefined && (numberAt(16) !== width || numberAt(20) !== height)) throw new Error('PNG dimensions don’t match.');
    if (numberAt(16) < 1 || numberAt(20) < 1 || numberAt(16) > MAX_EDGE || numberAt(20) > MAX_EDGE) throw new Error('Invalid PNG size.');
    return bytes;
  }

  const HEX = /^#[0-9a-f]{6}$/i;
  // Vector geometry is checked strictly before it is turned into SVG markup.
  function checkVector(vector, width, height) {
    if (!vector || typeof vector !== 'object') throw new Error('Invalid vector data.');
    if (vector.width !== width || vector.height !== height) throw new Error('Vector size doesn’t match.');
    if (vector.background !== null && !HEX.test(vector.background)) throw new Error('Invalid vector color.');
    if (vector.kind === 'shapes') {
      if (!Array.isArray(vector.layers) || vector.layers.length > 1024) throw new Error('Invalid vector layers.');
      let size = 0;
      for (const layer of vector.layers) {
        if (!layer || !HEX.test(layer.color) || typeof layer.d !== 'string' || !/^[MmAaHhVvZz0-9 .\-]*$/.test(layer.d)) {
          throw new Error('Invalid vector path.');
        }
        size += layer.d.length;
      }
      if (size > 8 * 1024 * 1024) throw new Error('Vector output is too large.');
    } else if (vector.kind === 'text') {
      if (!HEX.test(vector.color) || !Array.isArray(vector.rows) || vector.rows.length > 2048) throw new Error('Invalid text data.');
      if (!(vector.cell >= 1 && vector.cell <= 64) || !(vector.lineHeight >= 1 && vector.lineHeight <= 128)) throw new Error('Invalid text metrics.');
      if (!Number.isInteger(vector.columns) || vector.columns < 1 || vector.columns > MAX_EDGE) throw new Error('Invalid text metrics.');
      let chars = 0;
      for (const row of vector.rows) {
        if (typeof row !== 'string' || !/^[\x20-\x7e]*$/.test(row)) throw new Error('Invalid text row.');
        chars += row.length + 1;
      }
      if (chars > 70000) throw new Error('Vector text is too long.');
      if (vector.runs !== null) {
        if (!Array.isArray(vector.runs) || vector.runs.length !== vector.rows.length) throw new Error('Invalid text colors.');
        vector.runs.forEach((runs, row) => {
          if (!Array.isArray(runs)) throw new Error('Invalid text colors.');
          for (const run of runs) {
            if (!run || !HEX.test(run.color) || !Number.isInteger(run.start) || !Number.isInteger(run.end) ||
              run.start < 0 || run.end <= run.start || run.end > vector.rows[row].length) throw new Error('Invalid text colors.');
          }
        });
      }
    } else throw new Error('Invalid vector data.');
  }

  async function loadMonoFont() {
    if (monoFont) return monoFont;
    const fonts = await figma.listAvailableFontsAsync();
    const families = ['JetBrains Mono', 'Roboto Mono', 'IBM Plex Mono', 'Source Code Pro', 'Space Mono', 'Courier New', 'Courier'];
    for (const family of families) {
      for (const style of ['Bold', 'Regular']) {
        if (fonts.some(f => f.fontName.family === family && f.fontName.style === style)) {
          monoFont = { family, style };
          await figma.loadFontAsync(monoFont);
          return monoFont;
        }
      }
    }
    throw new Error('No monospace font is available for vector ASCII.');
  }
  const solid = hex => ({ type: 'SOLID', color: { r: parseInt(hex.slice(1, 3), 16) / 255,
    g: parseInt(hex.slice(3, 5), 16) / 255, b: parseInt(hex.slice(5, 7), 16) / 255 } });

  async function buildVector(vector) {
    let frame;
    if (vector.kind === 'shapes') {
      const paths = vector.layers.map(l => '<path fill="' + l.color + '" d="' + l.d + '"/>').join('');
      frame = figma.createNodeFromSvg('<svg xmlns="http://www.w3.org/2000/svg" width="' + vector.width + '" height="' +
        vector.height + '" viewBox="0 0 ' + vector.width + ' ' + vector.height + '">' + paths + '</svg>');
    } else {
      const font = await loadMonoFont();
      frame = figma.createFrame();
      frame.resize(vector.width, vector.height);
      const text = figma.createText();
      frame.appendChild(text);
      text.fontName = font;
      text.fontSize = vector.cell / 0.6;
      text.lineHeight = { unit: 'PIXELS', value: vector.lineHeight };
      text.characters = vector.rows.join('\n');
      text.fills = [solid(vector.color)];
      if (vector.runs) {
        let offset = 0;
        vector.rows.forEach((row, index) => {
          for (const run of vector.runs[index]) text.setRangeFills(offset + run.start, offset + run.end, [solid(run.color)]);
          offset += row.length + 1;
        });
      }
      // Monospace advances differ slightly per font; correct them so columns match the grid.
      const longest = Math.max(1, ...vector.rows.map(r => r.length));
      if (text.width > 0) text.letterSpacing = { unit: 'PIXELS', value: (longest * vector.cell - text.width) / longest };
      text.x = 0; text.y = 0;
      text.name = 'ASCII';
    }
    frame.clipsContent = true;
    frame.fills = vector.background ? [solid(vector.background)] : [];
    return frame;
  }

  // Applies one or more rendered results. Everything is validated before the document changes,
  // all changes share one undo step, and a failure rolls back what was already changed.
  async function applyResults(message) {
    if (applying) return;
    applying = true;
    const created = [];
    const changed = [];
    try {
      const mode = message.mode === 'replace' ? 'replace' : 'new';
      const items = Array.isArray(message.items) ? message.items : [];
      if (items.length < 1 || items.length > MAX_BATCH) throw new Error('Nothing to apply.');
      const effect = EFFECTS.includes(message.effect) ? message.effect : 'effect';
      const settings = cleanSettings(message.settings);
      const jobs = [];
      let total = 0;
      for (const item of items) {
        const width = item && item.width;
        const height = item && item.height;
        if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1 ||
          width > MAX_EDGE || height > MAX_EDGE) throw new Error('Output size must be between 1 and 2048 px.');
        const job = { width, height, name: typeof item.name === 'string' ? item.name.slice(0, 100) : 'Image' };
        if (item.vector) { checkVector(item.vector, width, height); job.vector = item.vector; }
        else { job.bytes = decodePngBytes(item.bytes, width, height); total += job.bytes.length; }
        if (item.sourceId) {
          const source = sources.get(item.sourceId);
          if (!source) throw new Error('Source info is stale. Import the selection again.');
          if (source.pageId !== figma.currentPage.id) throw new Error('Go back to the source’s page or load a new image.');
          const node = await figma.getNodeByIdAsync(item.sourceId);
          if (!node || node.removed || !('absoluteBoundingBox' in node) || !node.absoluteBoundingBox) {
            throw new Error('A source layer was deleted. Import the selection again.');
          }
          Object.assign(job, { node, source, sourceHash: source.sourceHash });
        } else if (item.sourceBytes) {
          job.sourceBytes = decodePngBytes(item.sourceBytes);
          total += job.sourceBytes.length;
        }
        job.replace = mode === 'replace' && !job.vector && !!job.node && canReplace(job.node);
        if (mode === 'replace' && !job.replace && items.length === 1 && !job.vector) {
          throw new Error('This layer can’t be edited in place. Use “New layer” instead.');
        }
        if (total > MAX_TOTAL_BYTES) throw new Error('The output is too large. Apply fewer layers at once.');
        jobs.push(job);
      }
      const results = [];
      for (const job of jobs) {
        if (!job.sourceHash && job.sourceBytes) job.sourceHash = figma.createImage(job.sourceBytes).hash;
        if (job.replace) results.push(replaceFills(job, effect, settings, changed));
        else results.push(await createLayer(job, effect, settings, created));
      }
      figma.currentPage.selection = results;
      if (created.length) figma.viewport.scrollAndZoomIntoView(results);
      figma.commitUndo();
      const replaced = jobs.filter(j => j.replace).length;
      figma.notify(replaced ? 'Pixel Lab: ' + (replaced === 1 ? 'image' : replaced + ' images') + ' updated. Press ⌘Z to undo.'
        : 'Pixel Lab: ' + (created.length === 1 ? 'new layer' : created.length + ' new layers') + ' created.');
      send({ type: 'applied', mode: replaced ? 'replace' : 'new', replaced, created: created.length,
        name: results[0].name, output: jobs[0].vector ? 'vector' : 'image',
        items: jobs.map(j => ({ sourceId: j.node ? j.node.id : null, replaced: j.replace,
          restorable: !!(j.replace && (editState(j.node) || {}).restorable) })) });
    } catch (err) {
      for (const node of created) if (!node.removed) node.remove();
      for (const change of changed.reverse()) {
        if (change.node.removed) continue;
        change.node.fills = change.fills;
        change.node.setPluginData(DATA_KEY, change.data);
      }
      send({ type: 'error', operation: 'apply', message: errorText(err) });
    } finally {
      applying = false;
    }
  }

  // Replaces the image of an imported layer. The first edit hides the original fills and keeps
  // the source image; later edits only swap the effect fill, preserving any fill tweaks.
  function replaceFills(job, effect, settings, changed) {
    const node = job.node;
    const fills = node.fills.slice();
    changed.push({ node, fills, data: node.getPluginData(DATA_KEY) });
    const image = figma.createImage(job.bytes);
    const effectFill = { type: 'IMAGE', imageHash: image.hash, scaleMode: 'FILL' };
    const state = editState(node);
    let next, mode, originalVisible;
    if (state && state.data.sourceHash === job.sourceHash) {
      next = fills.slice();
      const index = next.findIndex((f, i) => i > state.sourceIndex && f.type === 'IMAGE' && f.imageHash === state.data.effectHash);
      if (index >= 0) next[index] = Object.assign({}, next[index], { imageHash: image.hash });
      else next.push(effectFill);
      mode = state.data.mode;
      originalVisible = state.data.originalVisible;
    } else {
      originalVisible = fills.map(f => f.visible !== false);
      next = fills.map(f => Object.assign({}, f, { visible: false })).concat([hiddenImage(job.sourceHash), effectFill]);
      mode = 'replace';
    }
    node.fills = next;
    writeData(node, { mode, output: 'image', effect, settings, sourceHash: job.sourceHash, effectHash: image.hash,
      pixelWidth: job.width, pixelHeight: job.height, originalVisible });
    return node;
  }

  async function createLayer(job, effect, settings, created) {
    let logicalWidth = job.width;
    let logicalHeight = job.height;
    let x = figma.viewport.center.x - job.width / 2;
    let y = figma.viewport.center.y - job.height / 2;
    if (job.node) {
      const box = job.node.absoluteBoundingBox;
      logicalWidth = job.source.width;
      logicalHeight = job.source.height;
      x = box.x + box.width + 32;
      y = box.y;
    }
    if (![logicalWidth, logicalHeight, x, y].every(Number.isFinite) || logicalWidth <= 0 || logicalHeight <= 0) {
      throw new Error('Invalid layer dimensions.');
    }
    const source = job.sourceHash ? [hiddenImage(job.sourceHash)] : [];
    let node;
    let effectHash = null;
    if (job.vector) {
      node = await buildVector(job.vector);
      created.push(node);
      figma.currentPage.appendChild(node);
      node.rescale(logicalWidth / job.width);
      node.fills = source.concat(node.fills);
    } else {
      // createImage validates the PNG before any layer is created.
      const image = figma.createImage(job.bytes);
      effectHash = image.hash;
      node = figma.createRectangle();
      created.push(node);
      figma.currentPage.appendChild(node);
      node.resize(logicalWidth, logicalHeight);
      node.fills = source.concat([{ type: 'IMAGE', imageHash: image.hash, scaleMode: 'FILL' }]);
    }
    node.x = x;
    node.y = y;
    node.name = 'Pixel Lab / ' + effect.toUpperCase() + (job.vector ? ' / Vector / ' : ' / ') + job.name;
    if (job.sourceHash) {
      writeData(node, { mode: 'new', output: job.vector ? 'vector' : 'image', effect, settings, sourceHash: job.sourceHash,
        effectHash, pixelWidth: job.width, pixelHeight: job.height, originalVisible: [] });
    } else node.setRelaunchData({ open: '' });
    return node;
  }

  // Puts back the fills a layer had before its first in-place edit and forgets the effect.
  async function restoreOriginal(message) {
    if (applying) return;
    applying = true;
    try {
      const node = message.sourceId ? await figma.getNodeByIdAsync(message.sourceId) : null;
      if (!node || node.removed) throw new Error('The layer was deleted. Select it again.');
      const state = editState(node);
      if (!state || !state.restorable) throw new Error('This layer has no original to restore.');
      const visible = state.data.originalVisible;
      node.fills = state.fills.slice(0, visible.length).map((f, i) => Object.assign({}, f, { visible: visible[i] }));
      node.setPluginData(DATA_KEY, '');
      figma.currentPage.selection = [node];
      figma.commitUndo();
      figma.notify('Pixel Lab: original restored. Press ⌘Z to undo.');
      send({ type: 'restored', name: node.name });
      reportSelection();
    } catch (err) {
      send({ type: 'error', operation: 'restore', message: errorText(err) });
    } finally {
      applying = false;
    }
  }

  figma.ui.onmessage = async message => {
    if (!message || typeof message.type !== 'string') return;
    if (message.type === 'ready') reportSelection();
    if (message.type === 'import-selection') await importSelection();
    if (message.type === 'apply') await applyResults(message);
    if (message.type === 'restore') await restoreOriginal(message);
  };
  figma.on('selectionchange', reportSelection);
  reportSelection();
})();
