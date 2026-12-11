/* global PixelLab */
(function () {
  'use strict';
  const $ = id => document.getElementById(id);
  const standalone = window.parent === window;
  const post = message => { if (!standalone) parent.postMessage({ pluginMessage: message }, '*'); };
  const numeric = ['cell', 'contrast', 'brightness', 'gamma', 'threshold', 'matrix', 'angle',
    'dissolve', 'feather', 'maskSize', 'seed', 'maxEdge'];
  const booleans = ['invert', 'sourceColor', 'transparent', 'reverse'];
  const strings = ['foreground', 'background', 'chars', 'mask'];
  // Typed values next to each slider: how a value is shown and how typed text is read back.
  const percent = { format: v => Math.round(v * 100) + '%', parse: n => n / 100, unit: 0.01 };
  const valueFields = {
    cell: { format: v => v + ' px' }, maskSize: { format: v => v + ' px' }, angle: { format: v => v + '°' },
    dissolve: percent, feather: percent, threshold: percent,
    contrast: { format: v => v.toFixed(2) }, gamma: { format: v => v.toFixed(2) },
    brightness: { format: v => (v > 0 ? '+' : '') + v.toFixed(2) }
  };
  let effect = 'bayer';
  let source = null;
  let sourceInfo = null;
  let selectionValid = false;
  let hostReady = false;
  let sourceBusy = false;
  let busy = false;
  let rendering = false;
  let generation = 0;
  let loadGeneration = 0;
  let previewTimer;
  let compare = false;
  let lastOutput = null;
  let applyTimeout;
  let autoImported = false;
  let lastSelection = null;

  function status(message, kind) { $('status').textContent = message; $('status').dataset.kind = kind || 'info'; }
  const vectorMode = () => $('format').value === 'vector';
  const itemCount = () => sourceInfo && sourceInfo.items ? sourceInfo.items.length : 1;
  const plural = (n, one, many) => n === 1 ? one : n + ' ' + many;
  function updateButtons() {
    $('fromSelection').disabled = standalone || !hostReady || !selectionValid || sourceBusy || busy;
    $('upload').disabled = sourceBusy || busy;
    $('demo').disabled = sourceBusy || busy;
    $('export').disabled = !source || sourceBusy || busy || rendering;
    $('export').textContent = vectorMode() ? 'Download SVG' : 'Download PNG';
    const canApply = !standalone && hostReady && !!source && !sourceBusy && !busy && !rendering;
    const n = itemCount();
    const replace = canReplace() && !vectorMode();
    $('apply').disabled = !canApply;
    $('apply').textContent = vectorMode() ? (n === 1 ? 'Create vector' : 'Create ' + n + ' vectors')
      : replace ? (n === 1 ? 'Update image' : 'Update ' + n + ' layers')
        : (n === 1 ? 'Create layer' : 'Create ' + n + ' layers');
    $('apply').title = vectorMode() ? 'Adds the effect as editable vector layers next to the source.'
      : replace ? 'Applies the effect to the selected Figma layers. You can edit it again or restore the original later.'
        : 'Adds the effect as a new image layer.';
    $('applyNew').hidden = !replace;
    $('applyNew').textContent = n === 1 ? 'New layer' : 'New layers';
    $('applyNew').disabled = !canApply;
    const restorable = !!(sourceInfo && sourceInfo.items && sourceInfo.items.length === 1 && sourceInfo.items[0].restorable);
    $('restore').hidden = !restorable;
    $('restore').disabled = !canApply;
    $('compare').disabled = !source || busy || rendering;
    $('settings').disabled = busy;
  }
  const sameIds = (a, b) => a.length === b.length && a.every((id, i) => id === b[i]);
  function selectionHint() {
    const m = lastSelection;
    if (!m) return;
    const items = sourceInfo && sourceInfo.items;
    const isSource = selectionValid && items && sameIds(items.map(i => i.sourceId), m.ids || []);
    let text;
    if (isSource && items.length > 1) {
      const editable = items.filter(i => i.replaceable).length;
      text = items.length + ' layers imported · ' + (editable === items.length ? 'all' : editable) + ' can be edited in place.';
    } else if (isSource) {
      text = items[0].edited ? 'Pixel Lab layer · editing from its original image.'
        : canReplace() ? 'Editing this layer in place.' : 'This layer can’t be edited in place; a new layer will be created.';
    } else if (selectionValid) {
      text = (m.count > 1 ? m.count + ' layers selected' : 'Selected: ' + m.name) + ' · click “Use selection” to import';
    } else {
      text = m.count > m.max ? 'Select up to ' + m.max + ' layers at a time.' : 'Select an image, layer or frame in Figma.';
    }
    $('selectionHint').textContent = text;
  }
  function canReplace() {
    return !!(sourceInfo && sourceInfo.items && sourceInfo.items.some(i => i.replaceable));
  }
  function options() {
    const input = { effect };
    for (const key of numeric) input[key] = Number($(key).value);
    for (const key of booleans) input[key] = $(key).checked;
    for (const key of strings) input[key] = $(key).value;
    return PixelLab.normalize(input);
  }
  function setValue(id, text) { if (document.activeElement !== $(id)) $(id).value = text; }
  function labels() {
    const p = options();
    for (const key of Object.keys(valueFields)) setValue(key + 'Value', valueFields[key].format(p[key]));
    setValue('foregroundHex', p.foreground);
    setValue('backgroundHex', p.background);
    $('foreground').disabled = $('foregroundHex').disabled = p.sourceColor;
    $('background').disabled = $('backgroundHex').disabled = p.transparent;
    $('asciiOptions').hidden = effect !== 'ascii';
    $('bayerOptions').hidden = effect !== 'bayer';
    $('halftoneOptions').hidden = effect !== 'halftone';
    $('maskControls').hidden = p.mask === 'none';
    $('noiseControls').hidden = p.mask !== 'noise';
    $('maskBadge').hidden = p.mask === 'none';
    for (const range of document.querySelectorAll('input[type=range]')) {
      const share = (Number(range.value) - Number(range.min)) / (Number(range.max) - Number(range.min));
      range.style.setProperty('--p', (share * 100).toFixed(1) + '%');
    }
    $('effectTag').textContent = (effect === 'bayer' ? 'BAYER / ' + p.matrix + '×' + p.matrix : effect.toUpperCase()) + (vectorMode() ? ' · VECTOR' : '');
    for (const button of document.querySelectorAll('[data-effect]')) button.setAttribute('aria-pressed', String(button.dataset.effect === effect));
    $('formatHint').textContent = vectorMode()
      ? (effect === 'ascii' ? 'ASCII becomes editable monospace text.' : 'Dots and pixels become vector shapes.') +
        ' Dissolve and soft edges apply per cell. Always added as a new layer.'
      : 'Small sources are never upscaled. Figma layers keep the source’s canvas size.';
    if (source) {
      const d = PixelLab.dimensions(source.width, source.height, p.maxEdge);
      $('outputStats').textContent = (vectorMode() ? 'SVG ' : 'PNG ') + d.width + ' × ' + d.height;
      $('resolutionLabel').textContent = vectorMode() ? d.width + ' × ' + d.height + ' px · vector'
        : d.width + ' × ' + d.height + ' px · PNG · transparency preserved';
    }
  }
  function applySettings(input) {
    const p = PixelLab.normalize(input);
    effect = p.effect;
    for (const key of numeric.concat(strings)) $(key).value = p[key];
    for (const key of booleans) $(key).checked = p[key];
    if (input && ['image', 'vector'].includes(input.format)) $('format').value = input.format;
    labels(); schedulePreview();
  }

  // Keyboard entry for slider values: type a number (units optional), Enter or Tab to commit,
  // Escape to cancel, ↑/↓ to step and Shift+↑/↓ to step ×10.
  function commitValue(key, raw) {
    const range = $(key), field = valueFields[key];
    const n = parseFloat(String(raw).replace(',', '.').replace(/[^0-9.+-]/g, ''));
    if (Number.isFinite(n)) {
      const min = Number(range.min), max = Number(range.max), step = Number(range.step) || 1;
      let value = Math.min(max, Math.max(min, field.parse ? field.parse(n) : n));
      value = Math.round((value - min) / step) * step + min;
      const decimals = (String(range.step).split('.')[1] || '').length;
      const next = String(Number(value.toFixed(decimals)));
      if (next !== range.value) { range.value = next; range.dispatchEvent(new Event('input', { bubbles: true })); }
    }
    $(key + 'Value').value = field.format(options()[key]);
  }
  function nudgeValue(key, direction, large) {
    const range = $(key);
    const step = Number(range.step) || 1;
    const unit = Math.max(step, valueFields[key].unit || step);
    commitValue(key, (valueFields[key].parse ? Number(range.value) * 100 : Number(range.value)) +
      direction * (large ? 10 : 1) * (valueFields[key].parse ? unit * 100 : unit));
  }
  for (const key of Object.keys(valueFields)) {
    const input = $(key + 'Value');
    input.addEventListener('focus', () => input.select());
    input.addEventListener('change', () => commitValue(key, input.value));
    input.addEventListener('keydown', event => {
      if (event.key === 'Enter') { event.preventDefault(); commitValue(key, input.value); input.select(); }
      else if (event.key === 'Escape') { event.preventDefault(); input.value = valueFields[key].format(options()[key]); input.blur(); }
      else if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
        event.preventDefault(); nudgeValue(key, event.key === 'ArrowUp' ? 1 : -1, event.shiftKey); input.select();
      }
    });
  }
  function commitHex(key, raw) {
    const match = String(raw).trim().match(/^#?([0-9a-f]{3}|[0-9a-f]{6})$/i);
    if (match) {
      const hex = '#' + (match[1].length === 3 ? match[1].replace(/./g, c => c + c) : match[1]).toLowerCase();
      if (hex !== $(key).value) { $(key).value = hex; $(key).dispatchEvent(new Event('input', { bubbles: true })); }
    }
    $(key + 'Hex').value = options()[key];
  }
  for (const key of ['foreground', 'background']) {
    const input = $(key + 'Hex');
    input.addEventListener('focus', () => input.select());
    input.addEventListener('change', () => commitHex(key, input.value));
    input.addEventListener('keydown', event => {
      if (event.key === 'Enter') { event.preventDefault(); commitHex(key, input.value); input.select(); }
      else if (event.key === 'Escape') { event.preventDefault(); input.value = options()[key]; input.blur(); }
    });
  }

  function canvasFor(asset, d) {
    const canvas = document.createElement('canvas'); canvas.width = d.width; canvas.height = d.height;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(asset, 0, 0, d.width, d.height);
    return canvas;
  }
  function showCanvas(canvas) {
    const display = $('previewCanvas');
    display.width = canvas.width; display.height = canvas.height;
    display.getContext('2d').drawImage(canvas, 0, 0);
  }
  function schedulePreview() {
    generation++;
    clearTimeout(previewTimer);
    rendering = !!source;
    $('rendering').classList.toggle('active', rendering);
    updateButtons();
    previewTimer = setTimeout(renderPreview, 90);
  }
  async function renderPreview() {
    if (!source) return;
    const token = generation;
    const p = options();
    const asset = source;
    try {
      const outputDimensions = PixelLab.dimensions(asset.width, asset.height, p.maxEdge);
      const d = PixelLab.dimensions(outputDimensions.width, outputDimensions.height, 820);
      const input = canvasFor(asset, d);
      const result = document.createElement('canvas');
      const stats = await PixelLab.render(input, result, p, d.width / outputDimensions.width, () => token !== generation);
      if (token !== generation) return;
      lastOutput = result;
      showCanvas(compare ? input : result);
      $('previewStats').textContent = 'PREVIEW ' + d.width + ' × ' + d.height + ' / ' + stats.milliseconds + ' ms';
      $('stageMark').textContent = (compare ? 'ORIGINAL' : p.effect.toUpperCase()) + ' · ' + sourceInfo.name;
      status(canReplace() && !vectorMode() ? 'Ready. “Update” replaces the image and keeps the original for later edits.'
        : 'Ready. Adjust settings or create the output.');
    } catch (err) {
      if (!(err instanceof PixelLab.Cancelled)) status('Preview: ' + err.message, 'error');
    } finally {
      if (token === generation) { rendering = false; $('rendering').classList.remove('active'); updateButtons(); }
    }
  }

  function demoCanvas() {
    const c = document.createElement('canvas'); c.width = 1200; c.height = 900;
    const ctx = c.getContext('2d');
    const bg = ctx.createLinearGradient(0, 0, 1200, 900); bg.addColorStop(0, '#f1dbb0'); bg.addColorStop(1, '#8c9485');
    ctx.fillStyle = bg; ctx.fillRect(0, 0, 1200, 900);
    ctx.strokeStyle = '#353e3433'; ctx.lineWidth = 1;
    for (let x = 0; x < 1200; x += 60) { ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, 900); ctx.stroke(); }
    for (let y = 0; y < 900; y += 60) { ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(1200, y); ctx.stroke(); }
    const shadow = ctx.createRadialGradient(660, 732, 8, 660, 732, 285); shadow.addColorStop(0, '#0c1913aa'); shadow.addColorStop(1, '#263c2900');
    ctx.save(); ctx.translate(660, 732); ctx.scale(1, 0.26); ctx.fillStyle = shadow; ctx.fillRect(-600, -800, 1200, 1600); ctx.restore();
    const sphere = ctx.createRadialGradient(490, 300, 20, 645, 479, 333); sphere.addColorStop(0, '#ffe9b6'); sphere.addColorStop(0.28, '#e6ac73'); sphere.addColorStop(0.62, '#a56c49'); sphere.addColorStop(0.86, '#4b4b3a'); sphere.addColorStop(1, '#1c2d26');
    ctx.beginPath(); ctx.arc(621, 453, 260, 0, Math.PI * 2); ctx.fillStyle = sphere; ctx.fill();
    ctx.save(); ctx.translate(621, 453); ctx.rotate(-0.38); ctx.strokeStyle = '#222e28'; ctx.lineWidth = 22;
    ctx.beginPath(); ctx.ellipse(0, 0, 393, 101, 0, 0, Math.PI); ctx.stroke();
    ctx.strokeStyle = '#f4deb1'; ctx.lineWidth = 9; ctx.beginPath(); ctx.ellipse(0, 0, 393, 101, 0, 0, Math.PI); ctx.stroke(); ctx.restore();
    ctx.fillStyle = '#2f3e32'; ctx.font = 'bold 82px monospace'; ctx.fillText('ORBITAL', 68, 122);
    ctx.font = '20px monospace'; ctx.fillText('STUDY 001 / LIGHT INTO PATTERN', 73, 162);
    ctx.font = '18px monospace'; ctx.fillText('PIXEL LAB', 73, 829); ctx.fillText('40.7° N / 29.0° E', 891, 829);
    ctx.beginPath(); ctx.arc(1022, 162, 24, 0, Math.PI * 2); ctx.fill();
    return c;
  }
  function setSource(asset, info) {
    source = asset; sourceInfo = info; compare = false; lastOutput = null;
    $('compare').setAttribute('aria-pressed', 'false'); $('compare').textContent = 'Show original';
    $('sourceName').textContent = info.name + ' · ' + asset.width + ' × ' + asset.height;
    $('sourceName').title = $('sourceName').textContent;
    $('sourceCard').dataset.kind = info.items ? 'figma' : 'local';
    selectionHint();
    // A Pixel Lab layer reopens with the settings it was made with.
    if (info.settings) { $('preset').value = 'custom'; applySettings(info.settings); }
    else { labels(); schedulePreview(); }
  }
  function decodeBlob(blob) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onerror = () => reject(new Error('Couldn’t read the image.'));
      reader.onload = () => {
        const image = new Image();
        image.onload = () => {
          if (!image.naturalWidth || image.naturalWidth * image.naturalHeight > 32000000) {
            reject(new Error('Images can be at most 32 megapixels.')); return;
          }
          // Keep only a bounded raster in memory; release the original decoded image.
          const d = PixelLab.dimensions(image.naturalWidth, image.naturalHeight, 2048);
          const canvas = canvasFor(image, d);
          image.src = ''; resolve(canvas);
        };
        image.onerror = () => reject(new Error('Couldn’t open the image. Choose a valid PNG, JPEG or WebP.'));
        image.src = String(reader.result);
      };
      reader.readAsDataURL(blob);
    });
  }
  async function loadBlob(blob, info) {
    const token = ++loadGeneration;
    sourceBusy = true; generation++; clearTimeout(previewTimer);
    status('Loading image…'); updateButtons();
    try {
      if (blob.size > 20 * 1024 * 1024) throw new Error('Files can be at most 20 MB.');
      const asset = await decodeBlob(blob);
      if (token === loadGeneration) setSource(asset, info);
    } catch (err) {
      status(err.message, 'error');
      // Cancelled old renders must not leave output buttons permanently disabled.
      rendering = false; $('rendering').classList.remove('active');
    } finally {
      if (token === loadGeneration) { sourceBusy = false; updateButtons(); }
    }
  }
  function pngBlob(canvas) {
    return new Promise((resolve, reject) => canvas.toBlob(blob => blob ? resolve(blob) : reject(new Error('Couldn’t create the PNG.')), 'image/png'));
  }
  const bytesOf = async blob => new Uint8Array(await blob.arrayBuffer());
  function releaseBusy() {
    clearTimeout(applyTimeout); busy = false; $('settings').disabled = false; labels(); updateButtons();
  }
  function download(blob, info, p, extension) {
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a'); link.href = url;
    const filename = info.name.replace(/\.[a-z0-9]{2,5}$/i, '').replace(/[^a-zA-Z0-9_\-]/g, '-').slice(0, 60) || 'image';
    link.download = 'pixel-lab-' + p.effect + '-' + filename + '.' + extension;
    document.body.appendChild(link); link.click(); link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60000);
  }
  // Renders one source at output size as PNG bytes or vector geometry.
  async function renderItem(asset, p, vector) {
    const d = PixelLab.dimensions(asset.width, asset.height, p.maxEdge);
    const input = canvasFor(asset, d);
    if (vector) {
      const image = input.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, d.width, d.height);
      return { width: d.width, height: d.height, vector: PixelLab.vectorize(image, p) };
    }
    const canvas = document.createElement('canvas');
    await PixelLab.render(input, canvas, p, 1);
    return { width: d.width, height: d.height, canvas };
  }
  async function output(action, mode) {
    if (!source || sourceBusy || busy || rendering) return;
    busy = true; updateButtons(); generation++;
    const p = options();
    const vector = vectorMode();
    const info = Object.assign({}, sourceInfo);
    status(vector ? 'Building vector output…' : 'Rendering full-resolution PNG…'); $('rendering').classList.add('active');
    try {
      if (action === 'export') {
        const result = await renderItem(source, p, vector);
        if (vector) download(new Blob([PixelLab.toSvg(result.vector)], { type: 'image/svg+xml' }), info, p, 'svg');
        else download(await pngBlob(result.canvas), info, p, 'png');
        status((vector ? 'SVG' : 'PNG') + ' downloaded · ' + result.width + ' × ' + result.height + ' px.');
        releaseBusy();
        return;
      }
      if (standalone || !hostReady) throw new Error('Open the plugin in Figma to create layers.');
      const list = info.items || [{ name: info.name, sourceId: null }];
      const items = [];
      for (let i = 0; i < list.length; i++) {
        if (list.length > 1) status('Rendering ' + (i + 1) + ' of ' + list.length + '…');
        const asset = i === 0 ? source : await decodeBlob(new Blob([list[i].bytes], { type: 'image/png' }));
        const result = await renderItem(asset, p, vector);
        const item = { name: list[i].name, sourceId: list[i].sourceId, width: result.width, height: result.height };
        if (vector) item.vector = result.vector;
        else item.bytes = await bytesOf(await pngBlob(result.canvas));
        // Uploaded and demo images travel with the result so the new layer can be edited again.
        if (!list[i].sourceId) item.sourceBytes = await bytesOf(await pngBlob(asset));
        items.push(item);
      }
      post({ type: 'apply', mode: vector ? 'new' : mode, effect: p.effect,
        settings: Object.assign({}, p, { format: vector ? 'vector' : 'image' }), items });
      status(mode === 'replace' && !vector ? 'Updating ' + plural(items.length, 'selected image', 'images') + '…'
        : 'Creating ' + plural(items.length, 'a new layer', 'new layers') + ' in Figma…');
      // Never retry automatically: a delayed host response could otherwise create duplicates.
      applyTimeout = setTimeout(() => {
        status('Figma is taking a while. Check your layers; applying stays locked until Figma responds.', 'error');
      }, 30000);
    } catch (err) {
      status(err.message, 'error'); releaseBusy();
    } finally { $('rendering').classList.remove('active'); }
  }

  for (const [id, preset] of Object.entries(PixelLab.PRESETS)) {
    const option = document.createElement('option'); option.value = id; option.textContent = preset.label; $('preset').appendChild(option);
  }
  $('preset').addEventListener('change', () => {
    const preset = PixelLab.PRESETS[$('preset').value];
    if (preset) { const edge = options().maxEdge; applySettings(Object.assign({}, preset.settings, { maxEdge: edge })); }
  });
  for (const key of numeric.concat(booleans, strings)) $(key).addEventListener('input', () => {
    $('preset').value = 'custom'; labels(); schedulePreview();
  });
  $('format').addEventListener('change', () => { labels(); updateButtons(); });
  $('chars').addEventListener('change', () => { $('chars').value = options().chars; });
  $('seed').addEventListener('change', () => { $('seed').value = options().seed; });
  for (const button of document.querySelectorAll('[data-effect]')) button.addEventListener('click', () => {
    effect = button.dataset.effect; $('preset').value = 'custom'; labels(); schedulePreview();
  });
  $('reset').addEventListener('click', () => { $('preset').value = 'print'; $('format').value = 'image'; applySettings(PixelLab.DEFAULTS); });
  $('upload').addEventListener('click', () => $('file').click());
  $('file').addEventListener('change', async () => {
    const file = $('file').files[0]; $('file').value = '';
    if (!file) return;
    if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type)) { status('Choose a PNG, JPEG or WebP file.', 'error'); return; }
    await loadBlob(file, { name: file.name });
  });
  $('demo').addEventListener('click', () => { loadGeneration++; setSource(demoCanvas(), { name: 'Orbital study · demo' }); });
  function importSelection() {
    sourceBusy = true; status('Importing Figma selection…'); updateButtons(); post({ type: 'import-selection' });
  }
  $('fromSelection').addEventListener('click', importSelection);
  $('restore').addEventListener('click', () => {
    const item = sourceInfo && sourceInfo.items && sourceInfo.items[0];
    if (!item || busy) return;
    busy = true; updateButtons(); status('Restoring the original…');
    post({ type: 'restore', sourceId: item.sourceId });
  });
  $('compare').addEventListener('click', () => {
    if (!source || !lastOutput) return;
    compare = !compare; $('compare').setAttribute('aria-pressed', String(compare));
    $('compare').textContent = compare ? 'Show effect' : 'Show original';
    showCanvas(compare ? canvasFor(source, { width: lastOutput.width, height: lastOutput.height }) : lastOutput);
    $('stageMark').textContent = (compare ? 'ORIGINAL' : effect.toUpperCase()) + ' · ' + sourceInfo.name;
  });
  $('export').addEventListener('click', () => output('export'));
  $('apply').addEventListener('click', () => output('apply', canReplace() ? 'replace' : 'new'));
  $('applyNew').addEventListener('click', () => output('apply', 'new'));
  window.onmessage = async event => {
    // Figma relays plugin messages through its own frames, so event.source is not reliably
    // `parent`. Only well-formed pluginMessage payloads are handled; everything else is ignored.
    if (standalone) return;
    const message = event.data && event.data.pluginMessage;
    if (!message || typeof message.type !== 'string') return;
    if (message.type === 'selection') {
      hostReady = true; selectionValid = message.valid === true; lastSelection = message;
      selectionHint(); updateButtons();
      // Opening the plugin with layers selected edits them straight away.
      if (!autoImported && selectionValid && !sourceBusy && !busy) { autoImported = true; importSelection(); }
      autoImported = true;
    } else if (message.type === 'images' && Array.isArray(message.items) && message.items.length) {
      const items = message.items.map((item, i) => ({ name: String(item.name), sourceId: item.sourceId,
        replaceable: item.replaceable === true, restorable: item.restorable === true, edited: item.edited === true,
        bytes: i === 0 ? null : new Uint8Array(item.bytes) }));
      const first = message.items[0];
      const settings = items.length === 1 && first.settings && typeof first.settings === 'object' ? first.settings : null;
      await loadBlob(new Blob([new Uint8Array(first.bytes)], { type: 'image/png' }), {
        name: items.length > 1 ? first.name + ' + ' + (items.length - 1) + ' more' : first.name, items, settings });
    } else if (message.type === 'import-complete') {
      // The image decoder owns its loading state after an image message.
      if (!sourceBusy || !source || message.failed) { sourceBusy = false; updateButtons(); }
    } else if (message.type === 'applied') {
      const parts = [];
      if (message.replaced) parts.push(plural(message.replaced, 'Image', 'images') + ' updated');
      if (message.created) parts.push(plural(message.created, (message.output === 'vector' ? 'vector' : 'new') + ' layer',
        (message.output === 'vector' ? 'vector' : 'new') + ' layers') + ' created');
      const text = parts.join(', ').replace(/^./, c => c.toUpperCase());
      status(text + (message.replaced ? '. The original is kept: edit again or restore it any time.' : '. The original was kept.'), 'success');
      // Edited layers now carry their source and settings; refresh their state from Figma.
      if (Array.isArray(message.items) && sourceInfo && sourceInfo.items) {
        for (const result of message.items) {
          const item = sourceInfo.items.find(i => i.sourceId && i.sourceId === result.sourceId);
          if (item && result.replaced) { item.edited = true; item.restorable = result.restorable === true; }
        }
        selectionHint();
      }
      releaseBusy();
    } else if (message.type === 'restored') {
      status('Original restored. Press ⌘Z in Figma to undo.', 'success'); releaseBusy(); importSelection();
    } else if (message.type === 'error') {
      if (message.operation === 'import') sourceBusy = false;
      if (message.operation === 'apply' || message.operation === 'restore') releaseBusy();
      status(message.message || 'Something went wrong.', 'error'); updateButtons();
    }
  };
  if (standalone) {
    $('hostLabel').textContent = 'BROWSER DEMO';
    $('hostLabel').classList.add('standalone');
    $('selectionHint').textContent = 'Browser demo: upload a file and download a PNG or SVG. Open in Figma to create layers.';
  }
  $('preset').value = 'print';
  setSource(demoCanvas(), { name: 'Orbital study · demo' });
  post({ type: 'ready' });
})();
