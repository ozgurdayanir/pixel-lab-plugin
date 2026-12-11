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
  function updateButtons() {
    $('fromSelection').disabled = standalone || !hostReady || !selectionValid || sourceBusy || busy;
    $('upload').disabled = sourceBusy || busy;
    $('demo').disabled = sourceBusy || busy;
    $('export').disabled = !source || sourceBusy || busy || rendering;
    const canApply = !standalone && hostReady && !!source && !sourceBusy && !busy && !rendering;
    const replace = canReplace();
    $('apply').disabled = !canApply;
    $('apply').textContent = replace ? 'Update image' : 'Create layer';
    $('apply').title = replace ? 'Applies the effect to the selected Figma layer. Undo with ⌘Z.' : 'Adds the effect as a new image layer.';
    $('applyNew').hidden = !replace;
    $('applyNew').disabled = !canApply;
    $('compare').disabled = !source || busy || rendering;
    $('settings').disabled = busy;
  }
  // In-place editing is only offered for layers the host reported as fill-replaceable.
  function selectionHint() {
    const m = lastSelection;
    if (!m) return;
    const isSource = selectionValid && sourceInfo && sourceInfo.sourceId === m.id;
    $('selectionHint').textContent = isSource ? (canReplace() ? 'Editing this layer in place.' : 'This layer can’t be edited in place; a new layer will be created.')
      : selectionValid ? 'Selected: ' + m.name + ' · click “Use selection” to import'
        : m.count > 1 ? 'Multiple layers selected. Select just one.' : 'Select a single image, layer or frame in Figma.';
  }
  function canReplace() { return !!(sourceInfo && sourceInfo.sourceId && sourceInfo.replaceable); }
  function options() {
    const input = { effect };
    for (const key of numeric) input[key] = Number($(key).value);
    for (const key of booleans) input[key] = $(key).checked;
    for (const key of strings) input[key] = $(key).value;
    return PixelLab.normalize(input);
  }
  function labels() {
    const p = options();
    for (const key of ['cell', 'maskSize']) $(key + 'Value').textContent = p[key] + ' px';
    for (const key of ['dissolve', 'feather', 'threshold']) $(key + 'Value').textContent = Math.round(p[key] * 100) + '%';
    for (const key of ['gamma', 'contrast']) $(key + 'Value').textContent = p[key].toFixed(2);
    $('brightnessValue').textContent = (p.brightness > 0 ? '+' : '') + p.brightness.toFixed(2);
    $('angleValue').textContent = p.angle + '°';
    $('foregroundHex').textContent = p.foreground;
    $('backgroundHex').textContent = p.background;
    $('foreground').disabled = p.sourceColor;
    $('background').disabled = p.transparent;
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
    $('effectTag').textContent = effect === 'bayer' ? 'BAYER / ' + p.matrix + '×' + p.matrix : effect.toUpperCase();
    for (const button of document.querySelectorAll('[data-effect]')) button.setAttribute('aria-pressed', String(button.dataset.effect === effect));
    if (source) {
      const d = PixelLab.dimensions(source.width, source.height, p.maxEdge);
      $('outputStats').textContent = 'PNG ' + d.width + ' × ' + d.height;
      $('resolutionLabel').textContent = d.width + ' × ' + d.height + ' px · PNG · transparency preserved';
    }
  }
  function applySettings(input) {
    const p = PixelLab.normalize(input);
    effect = p.effect;
    for (const key of numeric.concat(strings)) $(key).value = p[key];
    for (const key of booleans) $(key).checked = p[key];
    labels(); schedulePreview();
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
      status(canReplace() ? 'Ready. “Update image” replaces the selected layer’s image.' : 'Ready. Adjust settings or create the output.');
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
    $('sourceCard').dataset.kind = info.sourceId ? 'figma' : 'local';
    selectionHint();
    labels(); schedulePreview();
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
  function releaseBusy() {
    clearTimeout(applyTimeout); busy = false; $('settings').disabled = false; labels(); updateButtons();
  }
  async function output(action, mode) {
    if (!source || sourceBusy || busy || rendering) return;
    busy = true; updateButtons(); generation++;
    const p = options();
    const info = Object.assign({}, sourceInfo);
    status('Rendering full-resolution PNG…'); $('rendering').classList.add('active');
    try {
      const d = PixelLab.dimensions(source.width, source.height, p.maxEdge);
      const input = canvasFor(source, d);
      const canvas = document.createElement('canvas');
      await PixelLab.render(input, canvas, p, 1);
      const blob = await pngBlob(canvas);
      if (action === 'export') {
        const url = URL.createObjectURL(blob);
        const link = document.createElement('a'); link.href = url;
        const filename = info.name.replace(/\.[a-z0-9]{2,5}$/i, '').replace(/[^a-zA-Z0-9_\-]/g, '-').slice(0, 60) || 'image';
        link.download = 'pixel-lab-' + p.effect + '-' + filename + '.png';
        document.body.appendChild(link); link.click(); link.remove();
        setTimeout(() => URL.revokeObjectURL(url), 60000);
        status('PNG downloaded · ' + d.width + ' × ' + d.height + ' px.');
        releaseBusy();
      } else {
        if (standalone || !hostReady) throw new Error('Open the plugin in Figma to create layers.');
        post({ type: 'apply', mode, bytes: new Uint8Array(await blob.arrayBuffer()), width: d.width, height: d.height,
          effect: p.effect, name: info.name, sourceId: info.sourceId || null });
        status(mode === 'replace' ? 'Updating selected image…' : 'Creating a new layer in Figma…');
        // Never retry automatically: a delayed host response could otherwise create duplicates.
        applyTimeout = setTimeout(() => {
          status('Figma is taking a while. Check your layers; applying stays locked until Figma responds.', 'error');
        }, 20000);
      }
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
  $('chars').addEventListener('change', () => { $('chars').value = options().chars; });
  $('seed').addEventListener('change', () => { $('seed').value = options().seed; });
  for (const button of document.querySelectorAll('[data-effect]')) button.addEventListener('click', () => {
    effect = button.dataset.effect; $('preset').value = 'custom'; labels(); schedulePreview();
  });
  $('reset').addEventListener('click', () => { $('preset').value = 'print'; applySettings(PixelLab.DEFAULTS); });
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
      // Opening the plugin with a layer selected edits that layer straight away.
      if (!autoImported && selectionValid && !sourceBusy && !busy) { autoImported = true; importSelection(); }
      autoImported = true;
    } else if (message.type === 'image') {
      await loadBlob(new Blob([new Uint8Array(message.bytes)], { type: 'image/png' }), {
        name: message.name, sourceId: message.sourceId, replaceable: message.replaceable === true });
    } else if (message.type === 'import-complete') {
      // The image decoder owns its loading state after an image message.
      if (!sourceBusy || !source || message.failed) { sourceBusy = false; updateButtons(); }
    } else if (message.type === 'applied') {
      status(message.mode === 'replace' ? 'Image updated. Press ⌘Z in Figma to undo.'
        : 'New layer created. The original was kept.', 'success'); releaseBusy();
    } else if (message.type === 'error') {
      if (message.operation === 'import') sourceBusy = false;
      if (message.operation === 'apply') releaseBusy();
      status(message.message || 'Something went wrong.', 'error'); updateButtons();
    }
  };
  if (standalone) {
    $('hostLabel').textContent = 'BROWSER DEMO';
    $('hostLabel').classList.add('standalone');
    $('selectionHint').textContent = 'Browser demo: upload a file and download a PNG. Open in Figma to create layers.';
  }
  $('preset').value = 'print';
  setSource(demoCanvas(), { name: 'Orbital study · demo' });
  post({ type: 'ready' });
})();
