const test = require('node:test');
const assert = require('node:assert/strict');
const { createHost, pngHeader, makeReplaceable } = require('./host-mock.cjs');
const engine = require('../src/engine.js');
const SETTINGS = { effect: 'bayer', cell: 7, foreground: '#112233', format: 'image' };
function item(extra) {
  return Object.assign({ bytes: pngHeader(800, 600), width: 800, height: 600, name: 'Source', sourceId: 'src:1' }, extra);
}
function payload(extra, itemExtra) {
  return Object.assign({ type: 'apply', mode: 'new', effect: 'bayer', settings: SETTINGS, items: [item(itemExtra)] }, extra);
}
const data = node => JSON.parse(node.getPluginData('pixelLab'));

test('selection import uses bounded sRGB export and reports multi/empty selections', async () => {
  const host = createHost();
  assert.equal(host.messages.at(-1).valid, true);
  host.source.absoluteBoundingBox.width = 6000;
  await host.send({ type: 'import-selection' });
  assert.ok(host.source.lastExport.constraint.value < 1);
  assert.equal(host.source.lastExport.colorProfile, 'SRGB');
  const images = host.last('images');
  assert.equal(images.items.length, 1); assert.equal(images.items[0].sourceId, 'src:1');
  assert.equal(images.items[0].reduced, true); assert.equal(images.items[0].edited, false);
  host.figma.currentPage.selection = []; host.events.selectionchange();
  assert.equal(host.messages.at(-1).valid, false);
  await host.send({ type: 'import-selection' });
  assert.ok(host.messages.some(m => m.type === 'error' && m.operation === 'import'));
  host.figma.currentPage.selection = [host.source, host.extra]; host.events.selectionchange();
  assert.equal(host.messages.at(-1).count, 2); assert.equal(host.messages.at(-1).valid, true);
  host.figma.currentPage.selection = Array.from({ length: 13 }, () => host.source); host.events.selectionchange();
  assert.equal(host.messages.at(-1).valid, false);
});

test('apply creates a new layer beside the source that keeps its source image and settings', async () => {
  const host = createHost(); await host.send({ type: 'import-selection' });
  await host.send(payload());
  assert.equal(host.nodes.length, 1);
  const node = host.nodes[0];
  assert.equal(node.width, 1200); assert.equal(node.height, 900);
  assert.equal(node.x, 1272); assert.equal(node.y, 70);
  assert.equal(node.fills.length, 2);
  assert.equal(node.fills[0].visible, false); assert.equal(node.fills[1].type, 'IMAGE');
  assert.equal(data(node).sourceHash, node.fills[0].imageHash);
  assert.equal(data(node).settings.cell, 7); assert.equal(data(node).mode, 'new');
  assert.equal(node.relaunch.open, '');
  assert.equal(host.source.removed, false); assert.equal(host.undo.length, 1);
  assert.equal(host.last('applied').created, 1);
  await host.send(payload()); assert.equal(host.nodes.length, 2); assert.equal(host.undo.length, 2);
});

test('uploaded images use viewport center, pixel size and keep the uploaded source', async () => {
  const host = createHost();
  await host.send(payload({}, { sourceId: null, sourceBytes: pngHeader(1600, 1200) }));
  const node = host.nodes[0];
  assert.equal(node.width, 800); assert.equal(node.height, 600);
  assert.equal(node.x, 100); assert.equal(node.y, 200);
  assert.equal(node.fills[0].visible, false);
  assert.ok(host.figma.getImageByHash(data(node).sourceHash));
});

test('rejects stale sources, deleted layers, wrong page and malformed PNG without adding layers', async () => {
  const host = createHost();
  await host.send(payload()); assert.equal(host.nodes.length, 0);
  await host.send({ type: 'import-selection' });
  host.figma.currentPage.id = 'page:2'; await host.send(payload()); assert.equal(host.nodes.length, 0);
  host.figma.currentPage.id = 'page:1'; host.source.removed = true;
  await host.send(payload()); assert.equal(host.nodes.length, 0); host.source.removed = false;
  for (const bad of [{ width: 3000 }, { width: NaN }, { bytes: [1, 2, 3] },
    { bytes: 'bad' }, { bytes: pngHeader(700, 600) }, { bytes: [...pngHeader(800, 600), 300] }]) {
    await host.send(payload({}, bad)); assert.equal(host.messages.at(-1).type, 'error');
  }
  for (const bad of [{ items: [] }, { items: 'x' }, { items: Array.from({ length: 13 }, () => item()) }]) {
    await host.send(payload(bad)); assert.equal(host.messages.at(-1).type, 'error');
  }
  assert.equal(host.nodes.length, 0);
});

test('host errors roll back new layers and allow a successful retry', async () => {
  const host = createHost(); host.figma.imageError = true;
  await host.send(payload({}, { sourceId: null })); assert.equal(host.nodes.length, 0);
  host.figma.imageError = false; host.figma.resizeError = true;
  await host.send(payload({}, { sourceId: null })); assert.equal(host.nodes[0].removed, true);
  host.figma.resizeError = false; await host.send(payload({}, { sourceId: null }));
  assert.equal(host.messages.at(-1).type, 'applied');
});

test('overlapping selection exports and apply requests are serialized', async () => {
  const host = createHost(); let finish;
  host.source.exportAsync = () => new Promise(resolve => { finish = resolve; });
  const one = host.send({ type: 'import-selection' });
  await host.send({ type: 'import-selection' });
  finish(pngHeader(1200, 900)); await one;
  assert.equal(host.messages.filter(m => m.type === 'images').length, 1);
  let lookup;
  host.figma.getNodeByIdAsync = () => new Promise(resolve => { lookup = resolve; });
  const apply = host.send(payload()); await host.send(payload()); lookup(host.source); await apply;
  assert.equal(host.nodes.length, 1);
});

test('in-place edits keep the original, reopen from it and restore it in one undo step', async () => {
  const host = createHost();
  const tweak = { type: 'SOLID', color: { r: 1, g: 0, b: 0 }, opacity: 0.2 };
  makeReplaceable(host.source, [{ type: 'IMAGE', imageHash: 'original', scaleMode: 'CROP' }, Object.assign({ visible: false }, tweak)]);
  host.events.selectionchange();
  assert.equal(host.messages.at(-1).replaceable, true);
  await host.send({ type: 'import-selection' });
  const sourceHash = [...host.images.keys()][0];
  await host.send(payload({ mode: 'replace' }));
  assert.equal(host.nodes.length, 0);
  let fills = host.source.fills;
  assert.equal(fills.length, 4);
  assert.deepEqual(fills.slice(0, 3).map(f => f.visible), [false, false, false]);
  assert.equal(fills[2].imageHash, sourceHash); assert.notEqual(fills[3].visible, false);
  assert.equal(data(host.source).mode, 'replace'); assert.deepEqual(data(host.source).originalVisible, [true, false]);
  assert.equal(host.undo.length, 1); assert.equal(host.last('applied').items[0].restorable, true);

  // Reopening uses the stored source and settings instead of exporting the processed layer.
  const exports = host.source.exports;
  await host.send({ type: 'import-selection' });
  const reopened = host.last('images').items[0];
  assert.equal(host.source.exports, exports);
  assert.equal(reopened.edited, true); assert.equal(reopened.restorable, true); assert.equal(reopened.settings.cell, 7);

  // A second edit swaps only the effect fill and keeps a user tweak made on top of it.
  host.source.fills = host.source.fills.concat([tweak]);
  await host.send(payload({ mode: 'replace', settings: Object.assign({}, SETTINGS, { cell: 9 }) }));
  fills = host.source.fills;
  assert.equal(fills.length, 5); assert.equal(fills[4], tweak); assert.equal(fills[2].imageHash, sourceHash);
  assert.equal(data(host.source).settings.cell, 9); assert.equal(fills[3].imageHash, data(host.source).effectHash);

  await host.send({ type: 'restore', sourceId: 'src:1' });
  assert.equal(host.last('restored').type, 'restored');
  assert.deepEqual(host.source.fills.map(f => [f.imageHash || f.type, f.visible]), [['original', true], ['SOLID', false]]);
  assert.equal(host.source.fills[0].scaleMode, 'CROP');
  assert.equal(host.source.getPluginData('pixelLab'), ''); assert.equal(host.undo.length, 3);
  await host.send({ type: 'restore', sourceId: 'src:1' });
  assert.equal(host.messages.at(-1).operation, 'restore');

  // Rotated layers can't be edited in place: a single request errors and changes nothing.
  host.source.rotation = 30;
  await host.send({ type: 'import-selection' });
  await host.send(payload({ mode: 'replace' }));
  assert.equal(host.messages.at(-1).type, 'error'); assert.equal(host.source.fills.length, 2);
});

test('a layer whose stored source is missing is exported again instead of reopened', async () => {
  const host = createHost();
  makeReplaceable(host.source);
  await host.send({ type: 'import-selection' });
  await host.send(payload({ mode: 'replace' }));
  host.source.fills = host.source.fills.filter((f, i) => i !== 1);
  const exports = host.source.exports;
  await host.send({ type: 'import-selection' });
  assert.equal(host.source.exports, exports + 1); assert.equal(host.last('images').items[0].edited, false);
});

test('batch apply edits replaceable layers in place, adds new layers for the rest, in one undo step', async () => {
  const host = createHost();
  makeReplaceable(host.source);
  host.figma.currentPage.selection = [host.source, host.extra];
  await host.send({ type: 'import-selection' });
  const images = host.last('images');
  assert.equal(JSON.stringify(images.items.map(i => [i.sourceId, i.replaceable])), '[["src:1",true],["src:2",false]]');
  await host.send(payload({ mode: 'replace', items: [item(), item({ sourceId: 'src:2' })] }));
  const applied = host.last('applied');
  assert.equal(applied.replaced, 1); assert.equal(applied.created, 1);
  assert.equal(host.undo.length, 1);
  assert.equal(host.nodes.length, 1); assert.equal(host.nodes[0].x, 2000 + 1200 + 32);
  assert.equal(host.figma.currentPage.selection.length, 2);

  // A failure in the second item rolls back the first one.
  const before = host.source.fills;
  await host.send(payload({ mode: 'replace', items: [item(), item({ sourceId: 'src:2', bytes: [1, 2] })] }));
  assert.equal(host.messages.at(-1).type, 'error'); assert.equal(host.source.fills, before);
  host.extra.removed = true;
  await host.send(payload({ mode: 'replace', items: [item(), item({ sourceId: 'src:2' })] }));
  assert.equal(host.messages.at(-1).type, 'error'); assert.equal(host.source.fills, before); assert.equal(host.nodes.length, 1);
});

function imageData(width, height, value) {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < data.length; i += 4) { data[i] = data[i + 1] = data[i + 2] = value; data[i + 3] = 255; }
  return { data, width, height };
}

test('vector output builds shapes and editable text layers scaled to the source', async () => {
  const host = createHost(); await host.send({ type: 'import-selection' });
  const shapes = engine.vectorize(imageData(120, 90, 0), { effect: 'halftone', cell: 10 });
  await host.send(payload({ mode: 'replace' }, { vector: shapes, width: 120, height: 90, bytes: undefined }));
  const frame = host.nodes[0];
  assert.equal(host.last('applied').output, 'vector');
  assert.ok(frame.svg.includes('<path fill="#24211e"')); assert.equal(frame.clipsContent, true);
  assert.equal(frame.width, 1200); assert.equal(frame.fills[0].visible, false); assert.equal(frame.fills[1].type, 'SOLID');
  assert.equal(data(frame).output, 'vector'); assert.ok(frame.name.includes('Vector'));

  const text = engine.vectorize(imageData(120, 90, 0), { effect: 'ascii', cell: 10, sourceColor: true });
  await host.send(payload({}, { vector: text, width: 120, height: 90, bytes: undefined }));
  const textNode = host.nodes.at(-1).children[0];
  assert.equal(textNode.type, 'TEXT'); assert.equal(JSON.stringify(host.figma.loadedFont), '{"family":"Roboto Mono","style":"Bold"}');
  assert.equal(textNode.characters.split('\n').length, text.rows.length); assert.ok(textNode.rangeFills.length > 0);
  assert.ok(Math.abs(textNode.width + textNode.letterSpacing.value * 12 - 120) < 1);

  // Markup injection and malformed geometry are rejected before anything is created.
  const count = host.nodes.length;
  for (const bad of [Object.assign({}, shapes, { layers: [{ color: '#000000', d: 'M0 0"/><script>' }] }),
    Object.assign({}, shapes, { background: 'red' }), Object.assign({}, shapes, { width: 99 }),
    Object.assign({}, text, { rows: ['é'] }), Object.assign({}, text, { runs: [[{ start: 0, end: 999, color: '#000000' }]] })]) {
    await host.send(payload({}, { vector: bad, width: 120, height: 90, bytes: undefined }));
    assert.equal(host.messages.at(-1).type, 'error');
  }
  assert.equal(host.nodes.length, count);
});
