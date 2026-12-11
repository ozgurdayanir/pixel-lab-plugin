// Optional real Canvas/UI tests. npm install && npx playwright install chromium.
// Or set PLAYWRIGHT_MODULE and CHROME_PATH to existing installations.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const { createHost } = require('./host-mock.cjs');
const root = path.resolve(__dirname, '..');
const results = path.join(root, 'test-results');
fs.mkdirSync(results, { recursive: true });
const checks = [];
function pass(name, detail) { checks.push({ name, detail }); console.log('PASS:', name, detail || ''); }
async function ready(frame) {
  await frame.waitForFunction(() => !document.getElementById('export').disabled, { timeout: 20000 });
}
async function setRange(frame, id, value) {
  await frame.locator('#' + id).evaluate((el, v) => { el.value = v; el.dispatchEvent(new Event('input', { bubbles: true })); }, String(value));
}
(async () => {
  const browser = await chromium.launch({ headless: true, ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {}) });
  try {
    const context = await browser.newContext({ viewport: { width: 1020, height: 760 }, acceptDownloads: true });
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', err => errors.push(err.message));
    await page.goto(pathToFileURL(path.join(root, 'ui.html')).href);
    await ready(page);
    // Secondary settings live in collapsible sections; expand them so tests can reach every control.
    await page.evaluate(() => document.querySelectorAll('details').forEach(d => { d.open = true; }));
    assert.equal(await page.locator('#apply').isDisabled(), true);
    pass('Standalone demo loads and blocks host-only actions');
    const metrics = await page.evaluate(async () => {
      const E = window.PixelLab;
      const create = (w, h) => { const c = document.createElement('canvas'); c.width = w; c.height = h; return c; };
      const constant = value => { const c = create(64, 64); const ctx = c.getContext('2d'); ctx.fillStyle = 'rgb(' + value + ',' + value + ',' + value + ')'; ctx.fillRect(0, 0, 64, 64); return c; };
      const pixels = c => c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
      const countBlack = c => { const d = pixels(c); let n = 0; for (let i = 0; i < d.length; i += 4) if (d[i] === 0 && d[i+3] === 255) n++; return n; };
      const p = { contrast: 1, gamma: 1, brightness: 0, foreground: '#000000', background: '#ffffff', cell: 2, effect: 'bayer' };
      const out = create(64, 64);
      await E.render(constant(0), out, p, 1); const black = countBlack(out);
      await E.render(constant(255), out, p, 1); const white = countBlack(out);
      await E.render(constant(128), out, p, 1); const gray = countBlack(out);
      const alphaInput = create(128, 96), ac = alphaInput.getContext('2d');
      ac.fillStyle = '#666'; ac.fillRect(16, 0, 112, 96); ac.clearRect(60, 40, 12, 12);
      ac.clearRect(16, 0, 8, 96); ac.globalAlpha = 0.5; ac.fillRect(16, 0, 8, 96);
      const alpha = {}, hashes = {};
      for (const effect of ['ascii','bayer','halftone']) {
        await E.render(alphaInput, out, { ...p, effect, cell: 7 }, 1);
        const d = pixels(out);
        alpha[effect] = [d[3], d[(20 * 128 + 20) * 4 + 3], d[(45 * 128 + 65) * 4 + 3], d[(20 * 128 + 40) * 4 + 3]];
        let hash = 0; for (let i = 0; i < d.length; i++) hash = (Math.imul(hash, 31) + d[i]) | 0;
        hashes[effect] = hash;
      }
      const masks = {};
      for (const mask of ['noise','left','radial']) {
        await E.render(constant(128), out, { ...p, mask, dissolve: 1 }, 1);
        masks[mask] = pixels(out).some((v, i) => i % 4 === 3 && v !== 0);
      }
      await E.render(constant(128), out, { ...p, transparent: true }, 1);
      const transparent = pixels(out).filter((v, i) => i % 4 === 3 && v === 0).length;
      let cancelled = false;
      try { await E.render(constant(0), out, p, 1, () => true); } catch (err) { cancelled = err.name === 'Cancelled'; }
      const colorInput = create(64, 64); colorInput.getContext('2d').fillStyle = '#c02030'; colorInput.getContext('2d').fillRect(0,0,64,64);
      await E.render(colorInput, out, { ...p, sourceColor: true }, 1);
      const colorData = pixels(out); let sourceColored = false;
      for (let i=0; i<colorData.length; i+=4) if (colorData[i] === 192 && colorData[i+1] === 32 && colorData[i+2] === 48) sourceColored = true;
      return { black, white, gray, alpha, hashes, masks, transparent, cancelled, sourceColored };
    });
    assert.equal(metrics.black, 4096); assert.equal(metrics.white, 0); assert.equal(metrics.gray, 2048);
    assert.equal(new Set(Object.values(metrics.hashes)).size, 3);
    for (const a of Object.values(metrics.alpha)) { assert.equal(a[0], 0); assert.ok(a[1] >= 127 && a[1] <= 128); assert.equal(a[2], 0); assert.equal(a[3], 255); }
    assert.ok(Object.values(metrics.masks).every(v => v === false));
    assert.equal(metrics.transparent, 2048); assert.equal(metrics.cancelled, true); assert.equal(metrics.sourceColored, true);
    pass('Canvas pixel assertions: Bayer 0/50/100%, all effects differ, alpha holes/edges, all dissolve endpoints, color, cancellation', metrics);

    for (const preset of ['print','terminal','news','amber','color','dust']) {
      await page.selectOption('#preset', preset); await ready(page);
      await page.locator('#previewCanvas').screenshot({ path: path.join(results, preset + '.png') });
    }
    pass('All six presets render');
    await page.selectOption('#preset', 'print'); await ready(page);
    await page.screenshot({ path: path.join(results, 'pixel-lab-desktop.png') });
    const downloadPromise = page.waitForEvent('download'); await page.click('#export'); const download = await downloadPromise;
    const downloadPath = path.join(results, 'exported.png'); await download.saveAs(downloadPath);
    const png = fs.readFileSync(downloadPath);
    assert.equal(png.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
    assert.equal(png.readUInt32BE(16), 1200); assert.equal(png.readUInt32BE(20), 900);
    await ready(page); pass('Actual PNG download is valid and has full output dimensions', { width: 1200, height: 900, bytes: png.length });

    const fixture = await page.evaluate(() => {
      const c = document.createElement('canvas'); c.width = 640; c.height = 480;
      const ctx = c.getContext('2d'); const gradient = ctx.createLinearGradient(0,0,640,480);
      gradient.addColorStop(0,'#fbe4bc'); gradient.addColorStop(.5,'#b16038'); gradient.addColorStop(1,'#1a3535');
      ctx.fillStyle = gradient; ctx.fillRect(0,0,640,480); ctx.clearRect(260,190,120,100);
      return { png: c.toDataURL('image/png'), jpeg: c.toDataURL('image/jpeg'), webp: c.toDataURL('image/webp') };
    });
    const fixtureBytes = Buffer.from(fixture.png.split(',')[1], 'base64');
    fs.writeFileSync(path.join(results, 'input-fixture.png'), fixtureBytes);
    for (const [format, url] of Object.entries(fixture)) {
      const mime = format === 'jpeg' ? 'image/jpeg' : 'image/' + format;
      await page.locator('#file').setInputFiles({ name: 'test.' + format, mimeType: mime, buffer: Buffer.from(url.split(',')[1], 'base64') });
      await ready(page); assert.ok((await page.locator('#sourceName').textContent()).includes('640 × 480'));
    }
    await page.locator('#file').setInputFiles({ name: 'corrupt.png', mimeType: 'image/png', buffer: Buffer.from('not an image') });
    await page.waitForFunction(() => document.getElementById('status').dataset.kind === 'error');
    assert.equal(await page.locator('#export').isDisabled(), false);
    await page.click('#demo'); await ready(page);
    // Rapid edits must cancel stale previews rather than overwrite the latest setting.
    await setRange(page, 'cell', 3); await setRange(page, 'cell', 31); await setRange(page, 'cell', 7); await ready(page);
    assert.equal(await page.locator('#cellValue').textContent(), '7 px');
    await page.click('#compare'); assert.equal(await page.locator('#compare').getAttribute('aria-pressed'), 'true');
    await page.click('#compare'); pass('PNG/JPEG/WebP upload, invalid-file recovery, rapid input changes and original comparison');
    const largeFixture = await page.evaluate(() => {
      const c = document.createElement('canvas'); c.width = 2400; c.height = 1800;
      const ctx = c.getContext('2d'); const g = ctx.createLinearGradient(0,0,2400,1800);
      g.addColorStop(0,'#ffffff'); g.addColorStop(1,'#000000'); ctx.fillStyle = g; ctx.fillRect(0,0,2400,1800);
      return c.toDataURL('image/png').split(',')[1];
    });
    await page.locator('#file').setInputFiles({ name: 'large.png', mimeType: 'image/png', buffer: Buffer.from(largeFixture, 'base64') });
    await ready(page); await page.selectOption('#maxEdge', '2048'); await ready(page);
    assert.ok((await page.locator('#sourceName').textContent()).includes('2048 × 1536'));
    const largeDownloadPromise = page.waitForEvent('download'); await page.click('#export');
    const largeDownload = await largeDownloadPromise; const largePath = path.join(results, 'export-2048.png');
    await largeDownload.saveAs(largePath); const largePng = fs.readFileSync(largePath);
    assert.equal(largePng.readUInt32BE(16), 2048); assert.equal(largePng.readUInt32BE(20), 1536); await ready(page);
    pass('Large input downscales to 2048 px and actual exported PNG retains 2048 × 1536 dimensions');
    for (const mask of ['noise','left','radial']) {
      await page.selectOption('#mask', mask); await setRange(page, 'dissolve', 0.5); await ready(page);
      const alpha = await page.evaluate(() => {
        const c = document.getElementById('previewCanvas'); const d = c.getContext('2d').getImageData(0,0,c.width,c.height).data;
        let transparent = 0, visible = 0;
        for (let i=3;i<d.length;i+=4) { if (d[i]===0) transparent++; if (d[i]>0) visible++; }
        return { transparent, visible };
      });
      assert.ok(alpha.transparent > 0 && alpha.visible > 0);
    }
    pass('All three dissolve controls produce partial transparency in live UI');
    await page.click('#reset'); await page.click('#demo'); await ready(page);
    for (const width of [680, 420]) {
      await page.setViewportSize({ width, height: 820 });
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
      await page.screenshot({ path: path.join(results, 'pixel-lab-' + width + '.png'), fullPage: true });
    }
    pass('Responsive UI at 1020 / 680 / 420 px');
    await page.setViewportSize({ width: 1020, height: 760 });

    // Real iframe + real sandbox controller, with only the Figma document API mocked.
    const bridgePage = await context.newPage();
    bridgePage.on('pageerror', err => errors.push(err.message));
    const tasks = [];
    const host = createHost(message => {
      if (!bridgePage.isClosed()) tasks.push(bridgePage.evaluate(m => {
        const iframe = document.querySelector('iframe'); if (iframe) iframe.contentWindow.postMessage({ pluginMessage: m }, '*');
      }, Object.assign({}, message, message.bytes ? { bytes: Array.from(message.bytes) } : {})));
    });
    host.source.exportAsync = async () => new Uint8Array(fixtureBytes);
    await bridgePage.exposeFunction('hostMessage', message => host.send(message));
    await bridgePage.setContent('<html><body style="margin:0"><iframe title="Plugin" style="border:0;width:1020px;height:760px" sandbox="allow-scripts allow-downloads"></iframe></body></html>');
    await bridgePage.evaluate(html => {
      window.addEventListener('message', event => {
        const message = event.data && event.data.pluginMessage;
        if (!message || event.source !== document.querySelector('iframe').contentWindow) return;
        if (message.bytes) message.bytes = Array.from(message.bytes);
        window.hostMessage(message);
      });
      document.querySelector('iframe').srcdoc = html;
    }, fs.readFileSync(path.join(root, 'ui.html'), 'utf8'));
    const iframe = bridgePage.frameLocator('iframe');
    await iframe.locator('#fromSelection').waitFor();
    await bridgePage.waitForFunction(() => !!document.querySelector('iframe').contentWindow);
    let frame = bridgePage.frames().find(f => f !== bridgePage.mainFrame());
    await ready(frame);
    await frame.waitForFunction(() => !document.getElementById('fromSelection').disabled);
    await iframe.locator('#fromSelection').click(); await ready(frame);
    assert.ok((await iframe.locator('#sourceName').textContent()).includes('Test image'));
    await iframe.locator('#apply').click();
    await frame.waitForFunction(() => document.getElementById('status').textContent.includes('New layer created'));
    assert.equal(host.nodes.length, 1); assert.equal(host.nodes[0].width, 1200); assert.equal(host.nodes[0].height, 900);
    assert.equal(host.source.removed, false);
    await iframe.locator('#apply').click();
    await frame.waitForFunction(() => document.getElementById('status').textContent.includes('New layer created'));
    assert.equal(host.nodes.length, 2);
    // Deleting the source must fail cleanly and unlock the UI.
    host.source.removed = true;
    await iframe.locator('#apply').click();
    await frame.waitForFunction(() => document.getElementById('status').dataset.kind === 'error');
    assert.equal(host.nodes.length, 2); assert.equal(await iframe.locator('#export').isDisabled(), false);
    await Promise.all(tasks);
    pass('Sandboxed iframe ↔ controller bridge: selection import, PNG apply, two independent layers, deleted-source recovery');
    assert.deepEqual(errors, []); pass('No browser JavaScript errors');
    // Contact sheet generated from actual UI renderings, useful for checking effect differences.
    const gallery = await context.newPage(); await gallery.setViewportSize({ width: 1320, height: 1240 });
    const names = { print: '01 / Paper print · Bayer', terminal: '02 / Green terminal · ASCII', news: '03 / Newsprint · Halftone',
      amber: '04 / Amber pixels · Bayer 8×8', color: '05 / Color ASCII', dust: '06 / Pixel dust · Dissolve' };
    const cards = Object.entries(names).map(([key, label]) => '<article><img src="data:image/png;base64,' + fs.readFileSync(path.join(results, key + '.png')).toString('base64') + '"><p>' + label + '</p></article>').join('');
    await gallery.setContent('<html lang="en"><meta charset="utf-8"><style>*{box-sizing:border-box}body{margin:0;padding:38px;background:#161715;color:#eeeee4;font:15px Arial,sans-serif}header{display:flex;align-items:baseline;justify-content:space-between;margin-bottom:25px}h1{font-size:32px;letter-spacing:-1px;margin:0}h1 span{color:#e6fa8d}header p{font-size:12px;color:#a5a69a}main{display:grid;grid-template-columns:repeat(2,1fr);gap:22px}article{margin:0;padding:12px;border:1px solid #34352f;border-radius:10px;background:#1d1e1b}img{width:100%;height:285px;object-fit:contain;background:#24251f}article p{margin:13px 3px 3px;font-size:13px}footer{color:#a5a69a;font-size:11px;margin-top:23px}</style><header><h1>PIXEL <span>LAB</span></h1><p>6 PRESETS / ONE IMAGE</p></header><main>' + cards + '</main><footer>Real plugin previews · ASCII / Bayer / Halftone / alpha dissolve</footer></html>');
    await gallery.screenshot({ path: path.join(results, 'effects-overview.png'), fullPage: true });
    fs.writeFileSync(path.join(results, 'browser-report.json'), JSON.stringify({ date: new Date().toISOString(), browser: await browser.version(), checks, errors }, null, 2));
  } finally { await browser.close(); }
})().catch(err => { console.error(err); process.exitCode = 1; });
