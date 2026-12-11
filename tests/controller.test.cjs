const test = require('node:test');
const assert = require('node:assert/strict');
const { createHost, pngHeader } = require('./host-mock.cjs');
function payload(extra) { return Object.assign({ type: 'apply', bytes: pngHeader(800, 600), width: 800,
  height: 600, name: 'Source', effect: 'bayer', sourceId: 'src:1' }, extra); }
test('selection import uses bounded sRGB export and reports multi/empty selections', async () => {
  const host = createHost();
  assert.equal(host.messages.at(-1).valid, true);
  host.source.absoluteBoundingBox.width = 6000;
  await host.send({ type: 'import-selection' });
  assert.ok(host.source.lastExport.constraint.value < 1);
  assert.equal(host.source.lastExport.colorProfile, 'SRGB');
  assert.equal(host.messages.find(m => m.type === 'image').sourceId, 'src:1');
  host.figma.currentPage.selection = []; host.events.selectionchange();
  assert.equal(host.messages.at(-1).valid, false);
  await host.send({ type: 'import-selection' });
  assert.ok(host.messages.some(m => m.type === 'error' && m.operation === 'import'));
  host.figma.currentPage.selection = [host.source, host.source]; host.events.selectionchange();
  assert.equal(host.messages.at(-1).count, 2);
});
test('apply creates an independent image layer beside imported source with original logical size', async () => {
  const host = createHost(); await host.send({ type: 'import-selection' });
  await host.send(payload());
  assert.equal(host.nodes.length, 1);
  const node = host.nodes[0];
  assert.equal(node.width, 1200); assert.equal(node.height, 900);
  assert.equal(node.x, 1272); assert.equal(node.y, 70);
  assert.equal(node.fills[0].type, 'IMAGE'); assert.equal(node.relaunch.open, '');
  assert.equal(host.source.removed, false); assert.equal(host.undo.length, 1);
  assert.equal(host.messages.at(-1).type, 'applied');
  // Independent undo boundaries and unique layers for repeated output.
  await host.send(payload()); assert.equal(host.nodes.length, 2); assert.equal(host.undo.length, 2);
});
test('file input uses viewport center and pixel dimensions', async () => {
  const host = createHost(); await host.send(payload({ sourceId: null }));
  assert.equal(host.nodes[0].width, 800); assert.equal(host.nodes[0].height, 600);
  assert.equal(host.nodes[0].x, 100); assert.equal(host.nodes[0].y, 200);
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
    await host.send(payload(bad)); assert.equal(host.messages.at(-1).type, 'error');
  }
  assert.equal(host.nodes.length, 0);
});
test('host errors roll back new layers and allow a successful retry', async () => {
  const host = createHost(); host.figma.imageError = true;
  await host.send(payload({ sourceId: null })); assert.equal(host.nodes.length, 0);
  host.figma.imageError = false; host.figma.resizeError = true;
  await host.send(payload({ sourceId: null })); assert.equal(host.nodes[0].removed, true);
  host.figma.resizeError = false; await host.send(payload({ sourceId: null }));
  assert.equal(host.messages.at(-1).type, 'applied');
});
test('overlapping selection exports and apply requests are serialized', async () => {
  const host = createHost(); let finish;
  host.source.exportAsync = () => new Promise(resolve => { finish = resolve; });
  const one = host.send({ type: 'import-selection' });
  await host.send({ type: 'import-selection' });
  finish(pngHeader(1200, 900)); await one;
  assert.equal(host.messages.filter(m => m.type === 'image').length, 1);
  let lookup;
  host.figma.getNodeByIdAsync = () => new Promise(resolve => { lookup = resolve; });
  const apply = host.send(payload()); await host.send(payload()); lookup(host.source); await apply;
  assert.equal(host.nodes.length, 1);
});
test('replace mode swaps the source fills in place with a single undo step', async () => {
  const host = createHost();
  Object.assign(host.source, { type: 'RECTANGLE', width: 1200, height: 900, rotation: 0,
    fills: [{ type: 'IMAGE', imageHash: 'original' }],
    setPluginData(key, value) { this[key] = value; }, setRelaunchData(data) { this.relaunch = data; } });
  host.events.selectionchange();
  assert.equal(host.messages.at(-1).replaceable, true);
  await host.send({ type: 'import-selection' });
  assert.equal(host.messages.find(m => m.type === 'image').replaceable, true);
  await host.send(payload({ mode: 'replace' }));
  assert.equal(host.nodes.length, 0);
  assert.equal(host.source.fills.length, 1); assert.equal(host.source.fills[0].imageHash.startsWith('hash-'), true);
  assert.equal(host.undo.length, 1); assert.equal(host.messages.at(-1).mode, 'replace');
  // Layers with children or rotation fall back to an error instead of corrupting the layer.
  host.source.rotation = 30; host.source.fills = [];
  await host.send(payload({ mode: 'replace' }));
  assert.equal(host.messages.at(-1).type, 'error'); assert.equal(host.source.fills.length, 0);
});
