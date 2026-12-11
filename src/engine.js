// Shared browser/Node module. No document access, external assets or network calls.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.PixelLab = factory();
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';
  const DEFAULTS = Object.freeze({ effect: 'bayer', cell: 5, contrast: 1.15, brightness: 0,
    gamma: 1, threshold: 0.5, invert: false, foreground: '#24211e', background: '#f3ead7',
    sourceColor: false, transparent: false, chars: '@%#*+=-:. ', matrix: 4, angle: 45,
    mask: 'none', dissolve: 0, feather: 0.04, maskSize: 6, seed: 42, reverse: false, maxEdge: 1600 });
  const PRESETS = Object.freeze({
    print: { label: '01 / Paper print', settings: { effect: 'bayer', cell: 5 } },
    terminal: { label: '02 / Green terminal', settings: { effect: 'ascii', cell: 11,
      foreground: '#a6ef83', background: '#111b15', invert: true, contrast: 1.3 } },
    news: { label: '03 / Newsprint', settings: { effect: 'halftone', cell: 10, angle: 45,
      foreground: '#252525', background: '#efece4', contrast: 1.25 } },
    amber: { label: '04 / Amber pixels', settings: { effect: 'bayer', cell: 6, matrix: 8,
      foreground: '#ffb76b', background: '#211a16', invert: true } },
    color: { label: '05 / Color ASCII', settings: { effect: 'ascii', cell: 9,
      sourceColor: true, background: '#151719', invert: true } },
    dust: { label: '06 / Pixel dust', settings: { effect: 'bayer', cell: 4,
      mask: 'noise', dissolve: 0.32, feather: 0.02, maskSize: 7 } }
  });
  const clamp = (n, lo, hi) => Math.min(hi, Math.max(lo, n));
  const finite = (value, fallback) => typeof value === 'number' && Number.isFinite(value) ? value : fallback;
  function normalize(input) {
    const p = Object.assign({}, DEFAULTS, input || {});
    for (const key of ['invert', 'sourceColor', 'transparent', 'reverse']) p[key] = p[key] === true;
    const range = { cell: [2, 48], contrast: [0.2, 2.5], brightness: [-0.5, 0.5], gamma: [0.3, 2.5],
      threshold: [0, 1], angle: [0, 90], dissolve: [0, 1], feather: [0, 0.25], maskSize: [2, 64],
      seed: [0, 99999], maxEdge: [128, 2048] };
    for (const key of Object.keys(range)) p[key] = clamp(finite(p[key], DEFAULTS[key]), range[key][0], range[key][1]);
    p.maxEdge = Math.round(p.maxEdge);
    p.seed = Math.round(p.seed);
    if (!['ascii', 'bayer', 'halftone'].includes(p.effect)) p.effect = DEFAULTS.effect;
    if (!['none', 'noise', 'left', 'radial'].includes(p.mask)) p.mask = 'none';
    if (![2, 4, 8].includes(p.matrix)) p.matrix = 4;
    for (const key of ['foreground', 'background']) {
      if (typeof p[key] !== 'string' || !/^#[0-9a-f]{6}$/i.test(p[key])) p[key] = DEFAULTS[key];
    }
    // ASCII printable characters are predictable across platform monospace fonts.
    p.chars = typeof p.chars === 'string' ? p.chars.replace(/[^\x20-\x7e]/g, '').slice(0, 40) : DEFAULTS.chars;
    if (p.chars.length < 2) p.chars = DEFAULTS.chars;
    return p;
  }
  function dimensions(width, height, edge) {
    if (![width, height, edge].every(n => Number.isFinite(n) && n > 0)) throw new Error('Invalid image size.');
    const scale = Math.min(1, clamp(edge, 1, 2048) / Math.max(width, height));
    return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
  }
  function bayerMatrix(size) {
    let matrix = [[0]];
    while (matrix.length < size) {
      const n = matrix.length;
      const next = Array.from({ length: n * 2 }, () => new Array(n * 2));
      for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
        const v = matrix[y][x] * 4;
        next[y][x] = v; next[y][x + n] = v + 2;
        next[y + n][x] = v + 3; next[y + n][x + n] = v + 1;
      }
      matrix = next;
    }
    return matrix;
  }
  const MATRICES = { 2: bayerMatrix(2), 4: bayerMatrix(4), 8: bayerMatrix(8) };
  function noise(x, y, seed) {
    let h = (Math.imul(x + 1, 374761393) + Math.imul(y + 1, 668265263) + Math.imul(seed + 1, 1442695041)) | 0;
    h = Math.imul(h ^ (h >>> 13), 1274126177);
    return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
  }
  function smoothstep(a, b, value) {
    if (b <= a) return value >= b ? 1 : 0;
    const t = clamp((value - a) / (b - a), 0, 1);
    return t * t * (3 - 2 * t);
  }
  function maskAlpha(x, y, width, height, p, scale) {
    if (p.mask === 'none' || p.dissolve <= 0) return 1;
    if (p.dissolve >= 1) return 0;
    let field;
    if (p.mask === 'noise') {
      const size = Math.max(1, p.maskSize * (scale || 1));
      field = noise(Math.floor(x / size), Math.floor(y / size), p.seed);
    } else if (p.mask === 'left') field = (x + 0.5) / width;
    else field = Math.hypot((x + 0.5) / width - 0.5, (y + 0.5) / height - 0.5) / Math.SQRT1_2;
    if (p.reverse) field = 1 - field;
    return smoothstep(p.dissolve - p.feather, p.dissolve + p.feather, field);
  }
  const yieldFrame = () => new Promise(resolve => setTimeout(resolve, 0));
  class Cancelled extends Error { constructor() { super('Render cancelled'); this.name = 'Cancelled'; } }

  // Tone-adjusts the source once and returns a cell sampler shared by raster and vector output,
  // so both describe exactly the same pattern.
  function sampler(data, width, height, p) {
    const adjusted = new Uint8ClampedArray(data.length);
    const lookup = new Uint8ClampedArray(256);
    for (let i = 0; i < 256; i++) {
      let v = clamp((i / 255 - 0.5) * p.contrast + 0.5 + p.brightness, 0, 1);
      v = Math.pow(v, 1 / p.gamma);
      lookup[i] = Math.round(v * 255);
    }
    for (let i = 0; i < data.length; i += 4) {
      adjusted[i] = lookup[data[i]]; adjusted[i + 1] = lookup[data[i + 1]];
      adjusted[i + 2] = lookup[data[i + 2]]; adjusted[i + 3] = data[i + 3];
    }
    return function sample(cx, cy, areaW, areaH) {
      const x0 = clamp(Math.floor(cx - areaW / 2), 0, width - 1);
      const y0 = clamp(Math.floor(cy - areaH / 2), 0, height - 1);
      const x1 = clamp(Math.ceil(cx + areaW / 2), x0 + 1, width);
      const y1 = clamp(Math.ceil(cy + areaH / 2), y0 + 1, height);
      const stride = Math.max(1, Math.floor(Math.sqrt((x1 - x0) * (y1 - y0) / 64)));
      let r = 0, g = 0, b = 0, alpha = 0, count = 0;
      for (let y = y0; y < y1; y += stride) for (let x = x0; x < x1; x += stride) {
        const i = (y * width + x) * 4;
        const a = adjusted[i + 3] / 255;
        r += adjusted[i] * a; g += adjusted[i + 1] * a; b += adjusted[i + 2] * a; alpha += a; count++;
      }
      if (alpha === 0) return { luma: 1, color: p.foreground, rgb: null, coverage: 0, empty: true };
      r /= alpha; g /= alpha; b /= alpha;
      let luma = (r * 0.2126 + g * 0.7152 + b * 0.0722) / 255;
      if (p.invert) luma = 1 - luma;
      const rgb = [Math.round(r), Math.round(g), Math.round(b)];
      return { luma: clamp(luma + 0.5 - p.threshold, 0, 1),
        color: p.sourceColor ? 'rgb(' + rgb.join(',') + ')' : p.foreground,
        rgb, coverage: alpha / count, empty: false };
    };
  }

  /** Render at the exact supplied source size. scale maps output-pixel controls to preview size. */
  async function render(source, target, rawOptions, scale, cancelled) {
    const p = normalize(rawOptions);
    const width = source.width;
    const height = source.height;
    if (width < 1 || height < 1 || width > 2048 || height > 2048) throw new Error('Images up to 2048 × 2048 px can be processed.');
    const check = () => { if (cancelled && cancelled()) throw new Cancelled(); };
    check();
    const started = performance.now();
    const data = source.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, width, height).data;
    const sample = sampler(data, width, height, p);
    target.width = width; target.height = height;
    const ctx = target.getContext('2d', { willReadFrequently: true });
    ctx.clearRect(0, 0, width, height);
    if (!p.transparent) { ctx.fillStyle = p.background; ctx.fillRect(0, 0, width, height); }
    const cell = Math.max(1, p.cell * (scale || 1));
    if (p.effect === 'halftone') {
      const angle = p.angle * Math.PI / 180;
      const cos = Math.cos(angle), sin = Math.sin(angle);
      const corners = [[0, 0], [width, 0], [0, height], [width, height]].map(([x, y]) => [x * cos + y * sin, -x * sin + y * cos]);
      const minX = Math.floor(Math.min(...corners.map(c => c[0])) / cell) - 1;
      const maxX = Math.ceil(Math.max(...corners.map(c => c[0])) / cell) + 1;
      const minY = Math.floor(Math.min(...corners.map(c => c[1])) / cell) - 1;
      const maxY = Math.ceil(Math.max(...corners.map(c => c[1])) / cell) + 1;
      for (let row = minY; row <= maxY; row++) {
        if ((row - minY) % 16 === 0) { check(); await yieldFrame(); }
        for (let col = minX; col <= maxX; col++) {
          const u = (col + 0.5) * cell, v = (row + 0.5) * cell;
          const x = u * cos - v * sin, y = u * sin + v * cos;
          if (x < -cell || y < -cell || x > width + cell || y > height + cell) continue;
          const s = sample(x, y, cell, cell);
          const radius = Math.sqrt(1 - s.luma) * cell * Math.SQRT1_2;
          if (s.empty || radius < 0.05) continue;
          ctx.fillStyle = s.color;
          ctx.beginPath(); ctx.arc(x, y, radius, 0, Math.PI * 2); ctx.fill();
        }
      }
    } else {
      const cellHeight = p.effect === 'ascii' ? cell * 1.65 : cell;
      const matrix = MATRICES[p.matrix];
      ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.font = 'bold ' + (cell * 1.65) + 'px monospace';
      const rows = Math.ceil(height / cellHeight), columns = Math.ceil(width / cell);
      for (let row = 0; row < rows; row++) {
        if (row % 16 === 0) { check(); await yieldFrame(); }
        for (let col = 0; col < columns; col++) {
          const x = col * cell, y = row * cellHeight;
          const s = sample(x + cell / 2, y + cellHeight / 2, cell, cellHeight);
          if (s.empty) continue;
          ctx.fillStyle = s.color;
          if (p.effect === 'ascii') {
            const index = Math.min(p.chars.length - 1, Math.floor(s.luma * p.chars.length));
            ctx.fillText(p.chars[index], x + cell / 2, y + cellHeight / 2, cell);
          } else {
            const threshold = (matrix[row % p.matrix][col % p.matrix] + 0.5) / (p.matrix * p.matrix);
            if (s.luma < threshold) ctx.fillRect(Math.floor(x), Math.floor(y), Math.ceil(x + cell) - Math.floor(x), Math.ceil(y + cell) - Math.floor(y));
          }
        }
      }
    }
    check();
    // Multiply output alpha by the ORIGINAL per-pixel alpha and the dissolve field.
    // This preserves holes and antialiased contours, even with a solid paper background.
    const output = ctx.getImageData(0, 0, width, height);
    for (let y = 0; y < height; y++) {
      if (y % 128 === 0) { check(); await yieldFrame(); }
      for (let x = 0; x < width; x++) {
        const i = (y * width + x) * 4 + 3;
        output.data[i] = Math.round(output.data[i] * data[i] / 255 * maskAlpha(x, y, width, height, p, scale));
      }
    }
    check();
    ctx.putImageData(output, 0, 0);
    return { width, height, milliseconds: Math.round(performance.now() - started) };
  }
  const MAX_VECTOR_SHAPES = 30000;
  const MAX_VECTOR_CHARS = 60000;
  const round = n => Math.round(n * 100) / 100;
  const toHex = rgb => '#' + rgb.map(v => v.toString(16).padStart(2, '0')).join('');
  // Sampled colors are quantized so vector output stays a manageable number of layers.
  const quantize = rgb => toHex(rgb.map(v => Math.min(255, Math.round(v / 32) * 32)));
  const escapeXml = text => text.replace(/[<>&"']/g, c => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', '\'': '&apos;' })[c]);

  /**
   * Describes the effect as vector geometry instead of pixels. The source is an ImageData-like
   * { data, width, height } at output size. Cells are kept or dropped whole: partially transparent
   * cells and dissolve edges are thresholded at 50%, because vectors have no per-pixel alpha.
   */
  function vectorize(image, rawOptions) {
    const p = normalize(rawOptions);
    const width = image.width, height = image.height;
    if (!(width >= 1 && height >= 1 && width <= 2048 && height <= 2048)) throw new Error('Images up to 2048 × 2048 px can be processed.');
    const sample = sampler(image.data, width, height, p);
    const keep = (s, x, y) => !s.empty && s.coverage >= 0.5 && maskAlpha(x, y, width, height, p, 1) >= 0.5;
    const colorOf = s => p.sourceColor ? quantize(s.rgb) : p.foreground;
    const background = p.transparent ? null : p.background;
    const cell = p.cell;
    const tooDetailed = count => new Error('Too detailed for vector output (' + count + ' shapes, max ' + MAX_VECTOR_SHAPES +
      '). Increase the cell size or reduce the longest edge.');
    if (p.effect === 'ascii') {
      const lineHeight = cell * 1.65;
      const rows = Math.ceil(height / lineHeight), columns = Math.ceil(width / cell);
      if (rows * columns > MAX_VECTOR_CHARS) throw tooDetailed(rows * columns);
      const lines = [], runs = [];
      for (let row = 0; row < rows; row++) {
        let line = '';
        const rowRuns = [];
        for (let col = 0; col < columns; col++) {
          const x = col * cell, y = row * lineHeight;
          const s = sample(x + cell / 2, y + lineHeight / 2, cell, lineHeight);
          let char = ' ';
          if (keep(s, x + cell / 2, y + lineHeight / 2)) char = p.chars[Math.min(p.chars.length - 1, Math.floor(s.luma * p.chars.length))];
          line += char;
          if (p.sourceColor && char !== ' ') {
            const color = colorOf(s), last = rowRuns[rowRuns.length - 1];
            if (last && last.color === color && last.end === col) last.end = col + 1;
            else rowRuns.push({ start: col, end: col + 1, color });
          }
        }
        lines.push(line.replace(/ +$/, ''));
        runs.push(rowRuns);
      }
      return { kind: 'text', effect: p.effect, width, height, background, color: p.foreground, cell, lineHeight,
        columns, rows: lines, runs: p.sourceColor ? runs : null };
    }
    const layers = new Map();
    let shapes = 0;
    const add = (color, d) => {
      if (++shapes > MAX_VECTOR_SHAPES) throw tooDetailed(shapes + '+');
      const layer = layers.get(color);
      if (layer) layer.push(d); else layers.set(color, [d]);
    };
    if (p.effect === 'halftone') {
      const angle = p.angle * Math.PI / 180;
      const cos = Math.cos(angle), sin = Math.sin(angle);
      const corners = [[0, 0], [width, 0], [0, height], [width, height]].map(([x, y]) => [x * cos + y * sin, -x * sin + y * cos]);
      const minX = Math.floor(Math.min(...corners.map(c => c[0])) / cell) - 1;
      const maxX = Math.ceil(Math.max(...corners.map(c => c[0])) / cell) + 1;
      const minY = Math.floor(Math.min(...corners.map(c => c[1])) / cell) - 1;
      const maxY = Math.ceil(Math.max(...corners.map(c => c[1])) / cell) + 1;
      for (let row = minY; row <= maxY; row++) for (let col = minX; col <= maxX; col++) {
        const u = (col + 0.5) * cell, v = (row + 0.5) * cell;
        const x = u * cos - v * sin, y = u * sin + v * cos;
        if (x < -cell || y < -cell || x > width + cell || y > height + cell) continue;
        const s = sample(x, y, cell, cell);
        const radius = Math.sqrt(1 - s.luma) * cell * Math.SQRT1_2;
        if (radius < 0.05 || !keep(s, x, y)) continue;
        const r = round(radius);
        add(colorOf(s), 'M' + round(x - radius) + ' ' + round(y) + 'a' + r + ' ' + r + ' 0 1 0 ' + round(radius * 2) + ' 0a' + r + ' ' + r + ' 0 1 0 ' + round(-radius * 2) + ' 0z');
      }
    } else {
      const matrix = MATRICES[p.matrix];
      const rows = Math.ceil(height / cell), columns = Math.ceil(width / cell);
      for (let row = 0; row < rows; row++) {
        let run = null;
        const flush = () => {
          if (!run) return;
          const x0 = Math.floor(run.start * cell), x1 = Math.min(width, Math.ceil(run.end * cell));
          const y0 = Math.floor(row * cell), y1 = Math.min(height, Math.ceil((row + 1) * cell));
          add(run.color, 'M' + x0 + ' ' + y0 + 'h' + (x1 - x0) + 'v' + (y1 - y0) + 'h' + (x0 - x1) + 'z');
          run = null;
        };
        for (let col = 0; col < columns; col++) {
          const x = col * cell, y = row * cell;
          const s = sample(x + cell / 2, y + cell / 2, cell, cell);
          const threshold = (matrix[row % p.matrix][col % p.matrix] + 0.5) / (p.matrix * p.matrix);
          if (s.luma < threshold && keep(s, x + cell / 2, y + cell / 2)) {
            const color = colorOf(s);
            if (run && run.color === color && run.end === col) run.end = col + 1;
            else { flush(); run = { start: col, end: col + 1, color }; }
          } else flush();
        }
        flush();
      }
    }
    return { kind: 'shapes', effect: p.effect, width, height, background, shapes,
      layers: Array.from(layers, ([color, parts]) => ({ color, d: parts.join('') })) };
  }

  /** Serializes a vectorize() result as a standalone SVG document. */
  function toSvg(vector) {
    const { width, height } = vector;
    let body = vector.background ? '<rect width="' + width + '" height="' + height + '" fill="' + vector.background + '"/>' : '';
    if (vector.kind === 'text') {
      const size = round(vector.cell / 0.6);
      body += '<g font-family="ui-monospace, Menlo, Consolas, monospace" font-weight="700" font-size="' + size +
        '" fill="' + vector.color + '" xml:space="preserve" dominant-baseline="central">';
      vector.rows.forEach((line, row) => {
        if (!line.length) return;
        const y = round((row + 0.5) * vector.lineHeight);
        let content = escapeXml(line);
        const runs = vector.runs && vector.runs[row];
        if (runs) {
          content = ''; let cursor = 0;
          for (const run of runs) {
            content += escapeXml(line.slice(cursor, run.start)) + '<tspan fill="' + run.color + '">' + escapeXml(line.slice(run.start, run.end)) + '</tspan>';
            cursor = run.end;
          }
          content += escapeXml(line.slice(cursor));
        }
        body += '<text x="0" y="' + y + '" textLength="' + round(line.length * vector.cell) + '" lengthAdjust="spacing">' + content + '</text>';
      });
      body += '</g>';
    } else {
      for (const layer of vector.layers) body += '<path fill="' + layer.color + '" d="' + layer.d + '"/>';
    }
    return '<svg xmlns="http://www.w3.org/2000/svg" width="' + width + '" height="' + height + '" viewBox="0 0 ' + width + ' ' + height + '">' + body + '</svg>';
  }
  return { DEFAULTS, PRESETS, MAX_VECTOR_SHAPES, normalize, dimensions, bayerMatrix, noise, maskAlpha, render, vectorize, toSvg, Cancelled };
});
