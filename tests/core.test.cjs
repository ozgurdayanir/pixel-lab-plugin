const test = require('node:test');
const assert = require('node:assert/strict');
const engine = require('../src/engine.js');
test('Bayer matrices contain every rank exactly once, including canonical 2x2', () => {
  assert.deepEqual(engine.bayerMatrix(2), [[0, 2], [3, 1]]);
  for (const size of [2, 4, 8]) {
    const sorted = engine.bayerMatrix(size).flat().sort((a, b) => a - b);
    assert.deepEqual(sorted, Array.from({ length: size * size }, (_, i) => i));
  }
});
test('untrusted settings are bounded and color/character inputs validated', () => {
  const p = engine.normalize({ cell: Infinity, gamma: -9, seed: 1e9, maxEdge: 9999,
    threshold: NaN, foreground: 'red', background: '#ff0099', chars: '\n😀', matrix: 16,
    effect: 'bad', mask: 'bad', sourceColor: 'true', transparent: true });
  assert.equal(p.cell, 5); assert.equal(p.gamma, 0.3); assert.equal(p.seed, 99999);
  assert.equal(p.maxEdge, 2048); assert.equal(p.threshold, 0.5);
  assert.equal(p.foreground, engine.DEFAULTS.foreground); assert.equal(p.background, '#ff0099');
  assert.equal(p.chars, engine.DEFAULTS.chars); assert.equal(p.matrix, 4);
  assert.equal(p.effect, 'bayer'); assert.equal(p.mask, 'none');
  assert.equal(p.sourceColor, false); assert.equal(p.transparent, true);
  assert.equal(engine.normalize({ chars: 'AB\nCD😀' }).chars, 'ABCD');
});
test('aspect ratio is bounded without upscaling, even at extreme aspect ratios', () => {
  assert.deepEqual(engine.dimensions(4000, 3000, 1600), { width: 1600, height: 1200 });
  assert.deepEqual(engine.dimensions(80, 60, 2048), { width: 80, height: 60 });
  assert.deepEqual(engine.dimensions(100000, 1, 2048), { width: 2048, height: 1 });
  assert.throws(() => engine.dimensions(0, 20, 300));
});
test('noise is deterministic, seeded and uniformly distributed enough for dissolve', () => {
  let total = 0;
  const values = [];
  for (let y = 0; y < 80; y++) for (let x = 0; x < 80; x++) {
    const value = engine.noise(x, y, 42); assert.ok(value >= 0 && value < 1);
    assert.equal(value, engine.noise(x, y, 42)); total += value; values.push(value);
  }
  assert.ok(total / values.length > 0.48 && total / values.length < 0.52);
  assert.notEqual(engine.noise(1, 2, 42), engine.noise(1, 2, 43));
});
test('all dissolve masks have exact endpoints and monotonic removal', () => {
  for (const mask of ['noise', 'left', 'radial']) {
    for (const reverse of [false, true]) {
      let previous = 1;
      for (const dissolve of [0, 0.1, 0.5, 0.9, 1]) {
        const p = engine.normalize({ mask, dissolve, reverse });
        const value = engine.maskAlpha(23, 37, 100, 100, p, 1);
        assert.ok(value <= previous); previous = value;
        if (dissolve === 0) assert.equal(value, 1);
        if (dissolve === 1) assert.equal(value, 0);
      }
    }
  }
  const p = engine.normalize({ mask: 'left', dissolve: 0.5, feather: 0 });
  assert.equal(engine.maskAlpha(0, 50, 100, 100, p, 1), 0);
  assert.equal(engine.maskAlpha(99, 50, 100, 100, p, 1), 1);
  assert.equal(engine.maskAlpha(0, 50, 100, 100, Object.assign({}, p, { reverse: true }), 1), 1);
});
test('all shipped presets normalize to valid settings', () => {
  assert.equal(Object.keys(engine.PRESETS).length, 6);
  for (const preset of Object.values(engine.PRESETS)) {
    const p = engine.normalize(preset.settings); assert.ok(p.cell >= 2 && p.cell <= 48);
    assert.ok(['ascii', 'bayer', 'halftone'].includes(p.effect));
  }
});
