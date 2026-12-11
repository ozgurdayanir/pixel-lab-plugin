// Generated from src/code.js. Run npm run build after edits.
/* global figma, __html__ */
// Figma sandbox: all document access stays here; image processing lives in the UI.
(function () {
  'use strict';
  const MAX_EDGE = 2048;
  const MAX_BYTES = 24 * 1024 * 1024;
  let importing = false;
  let applying = false;
  // A bounded in-memory registry prevents stale UI/source IDs from targeting other nodes.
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

  function reportSelection() {
    const selection = figma.currentPage.selection;
    const node = selection.length === 1 ? selection[0] : null;
    const bounds = node && node.absoluteBoundingBox;
    const valid = !!(node && 'exportAsync' in node && bounds && bounds.width >= 1 && bounds.height >= 1);
    send({ type: 'selection', valid, name: node ? node.name : '', id: node ? node.id : null,
      count: selection.length, replaceable: valid && canReplace(node) });
  }

  async function importSelection() {
    if (importing) return;
    importing = true;
    try {
      const selection = figma.currentPage.selection;
      if (selection.length !== 1) throw new Error('Select a single image, layer or frame in Figma.');
      const node = selection[0];
      const box = node.absoluteBoundingBox;
      if (!box || box.width < 1 || box.height < 1 || !('exportAsync' in node)) {
        throw new Error('This selection can’t be exported as an image. Select a visible layer or frame.');
      }
      const pageId = figma.currentPage.id;
      // Use axis-aligned bounds so rotated layers and the exported PNG agree.
      const scale = Math.min(1, MAX_EDGE / Math.max(box.width, box.height));
      const bytes = await node.exportAsync({ format: 'PNG', constraint: { type: 'SCALE', value: scale },
        contentsOnly: true, useAbsoluteBounds: true, colorProfile: 'SRGB' });
      if (bytes.length > MAX_BYTES) throw new Error('The selection is too large. Use a smaller layer or frame.');
      if (node.removed) throw new Error('The source layer was deleted. Select again.');
      sources.set(node.id, { pageId, width: box.width, height: box.height });
      if (sources.size > 24) sources.delete(sources.keys().next().value);
      send({ type: 'image', bytes, name: node.name, sourceId: node.id, pageId,
        logicalWidth: box.width, logicalHeight: box.height,
        reduced: scale < 1, replaceable: canReplace(node) });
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
    if (numberAt(16) !== width || numberAt(20) !== height) throw new Error('PNG dimensions don’t match.');
    return bytes;
  }

  async function applyImage(message) {
    if (applying) return;
    applying = true;
    let rectangle = null;
    try {
      const width = message.width;
      const height = message.height;
      if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1 ||
        width > MAX_EDGE || height > MAX_EDGE) throw new Error('Output size must be between 1 and 2048 px.');
      const bytes = decodePngBytes(message.bytes, width, height);
      let logicalWidth = width;
      let logicalHeight = height;
      let x = figma.viewport.center.x - width / 2;
      let y = figma.viewport.center.y - height / 2;
      if (message.mode === 'replace') {
        await replaceImage(message, bytes, width, height);
        return;
      }
      if (message.sourceId) {
        const source = sources.get(message.sourceId);
        if (!source) throw new Error('Source info is stale. Import the selection again.');
        if (source.pageId !== figma.currentPage.id) throw new Error('Go back to the source’s page or load a new image.');
        const node = await figma.getNodeByIdAsync(message.sourceId);
        if (!node || node.removed || !('absoluteBoundingBox' in node) || !node.absoluteBoundingBox) {
          throw new Error('The source layer was deleted. Load a new image or import the selection again.');
        }
        const box = node.absoluteBoundingBox;
        logicalWidth = source.width;
        logicalHeight = source.height;
        x = box.x + box.width + 32;
        y = box.y;
      }
      if (![logicalWidth, logicalHeight, x, y].every(Number.isFinite) || logicalWidth <= 0 || logicalHeight <= 0) {
        throw new Error('Invalid layer dimensions.');
      }
      // createImage validates the PNG before any layer is created.
      const image = figma.createImage(bytes);
      rectangle = figma.createRectangle();
      figma.currentPage.appendChild(rectangle);
      rectangle.resize(logicalWidth, logicalHeight);
      rectangle.x = x;
      rectangle.y = y;
      const effect = ['ascii', 'bayer', 'halftone'].includes(message.effect) ? message.effect : 'effect';
      const sourceName = typeof message.name === 'string' ? message.name.slice(0, 100) : 'Image';
      rectangle.name = 'Pixel Lab / ' + effect.toUpperCase() + ' / ' + sourceName;
      rectangle.fills = [{ type: 'IMAGE', imageHash: image.hash, scaleMode: 'FILL' }];
      rectangle.setPluginData('pixelLab', JSON.stringify({ version: 1, effect, pixelWidth: width, pixelHeight: height }));
      rectangle.setRelaunchData({ open: '' });
      figma.currentPage.selection = [rectangle];
      figma.viewport.scrollAndZoomIntoView([rectangle]);
      figma.commitUndo();
      figma.notify('Pixel Lab: new layer created.');
      send({ type: 'applied', name: rectangle.name });
    } catch (err) {
      if (rectangle && !rectangle.removed) rectangle.remove();
      send({ type: 'error', operation: 'apply', message: errorText(err) });
    } finally {
      applying = false;
    }
  }

  // Replaces the fills of the imported source layer with the processed PNG. Position, size,
  // constraints, strokes and effects stay untouched; one undo step restores the original.
  async function replaceImage(message, bytes, width, height) {
    if (!message.sourceId) throw new Error('Import a Figma selection before editing in place.');
    const source = sources.get(message.sourceId);
    if (!source) throw new Error('Source info is stale. Import the selection again.');
    if (source.pageId !== figma.currentPage.id) throw new Error('Go back to the source’s page.');
    const node = await figma.getNodeByIdAsync(message.sourceId);
    if (!node || node.removed) throw new Error('The source layer was deleted. Import the selection again.');
    if (!canReplace(node)) throw new Error('This layer can’t be edited in place. Use “New layer” instead.');
    const effect = ['ascii', 'bayer', 'halftone'].includes(message.effect) ? message.effect : 'effect';
    const image = figma.createImage(bytes);
    node.fills = [{ type: 'IMAGE', imageHash: image.hash, scaleMode: 'FILL' }];
    node.setPluginData('pixelLab', JSON.stringify({ version: 1, effect, pixelWidth: width, pixelHeight: height }));
    node.setRelaunchData({ open: '' });
    figma.currentPage.selection = [node];
    figma.commitUndo();
    figma.notify('Pixel Lab: image updated. Press ⌘Z to undo.');
    send({ type: 'applied', mode: 'replace', name: node.name });
  }

  figma.ui.onmessage = async message => {
    if (!message || typeof message.type !== 'string') return;
    if (message.type === 'ready') reportSelection();
    if (message.type === 'import-selection') await importSelection();
    if (message.type === 'apply') await applyImage(message);
  };
  figma.on('selectionchange', reportSelection);
  reportSelection();
})();
