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
function flat(width, height, value, alpha) {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < data.length; i += 4) { data[i] = data[i + 1] = data[i + 2] = value; data[i + 3] = alpha === undefined ? 255 : alpha; }
  return { data, width, height };
}
test('vectorize merges Bayer runs, skips paper and transparent cells and honours dissolve', () => {
  const base = { effect: 'bayer', cell: 10, contrast: 1, foreground: '#000000' };
  const black = engine.vectorize(flat(100, 50, 0), base);
  assert.equal(black.kind, 'shapes'); assert.equal(black.shapes, 5); assert.equal(black.layers.length, 1);
  assert.equal(black.layers[0].d.split('M').length - 1, 5);
  assert.equal(engine.vectorize(flat(100, 50, 255), base).shapes, 0);
  assert.equal(engine.vectorize(flat(100, 50, 0, 0), base).shapes, 0);
  assert.equal(engine.vectorize(flat(100, 50, 0), { ...base, mask: 'left', dissolve: 1 }).shapes, 0);
  const half = engine.vectorize(flat(100, 50, 0), { ...base, mask: 'left', dissolve: 0.5, feather: 0 });
  assert.ok(half.layers[0].d.startsWith('M50 0'));
  assert.equal(engine.vectorize(flat(100, 50, 0), { ...base, transparent: true }).background, null);
  assert.equal(black.background, engine.DEFAULTS.background);
});
test('vectorize produces halftone dots, quantized sampled colors and ASCII rows', () => {
  const dots = engine.vectorize(flat(100, 100, 0), { effect: 'halftone', cell: 10, angle: 0 });
  assert.ok(dots.shapes >= 100); assert.ok(/^M-?[\d.]+ -?[\d.]+a/.test(dots.layers[0].d));
  const colored = engine.vectorize(flat(60, 60, 100), { effect: 'bayer', cell: 6, sourceColor: true, invert: true });
  assert.ok(colored.layers.every(l => /^#[0-9a-f]{6}$/.test(l.color)));
  const ascii = engine.vectorize(flat(100, 66, 0), { effect: 'ascii', cell: 10, chars: '@. ' });
  assert.equal(ascii.kind, 'text'); assert.equal(ascii.rows.length, 4); assert.equal(ascii.rows[0], '@'.repeat(10));
  assert.equal(ascii.runs, null);
  assert.equal(engine.vectorize(flat(100, 66, 255), { effect: 'ascii', cell: 10, chars: '@. ' }).rows[0], '');
});
test('vectorize refuses overly detailed output and SVG export is well formed', () => {
  assert.throws(() => engine.vectorize(flat(2000, 2000, 0), { effect: 'halftone', cell: 2 }), /Too detailed/);
  const svg = engine.toSvg(engine.vectorize(flat(40, 40, 0), { effect: 'ascii', cell: 10, chars: '<&' }));
  assert.ok(svg.startsWith('<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40"'));
  assert.ok(svg.includes('&lt;') && !svg.includes('<<'));
  assert.ok(engine.toSvg(engine.vectorize(flat(40, 40, 0), { effect: 'bayer', cell: 10 })).includes('<path fill="#24211e"'));
});
