const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');
function pngHeader(width, height, salt) {
  const bytes = new Uint8Array(24 + (salt || 0));
  bytes.set([137,80,78,71,13,10,26,10,0,0,0,13,73,72,68,82]);
  const view = new DataView(bytes.buffer); view.setUint32(16, width); view.setUint32(20, height);
  return bytes;
}
// Shared node behaviour: plugin data, relaunch data and removal.
function nodeBase(props) {
  return Object.assign({ removed: false, pluginData: {},
    getPluginData(key) { return this.pluginData[key] || ''; },
    setPluginData(key, value) { this.pluginData[key] = value; },
    setRelaunchData(data) { this.relaunch = data; },
    resize(w, h) { this.width = w; this.height = h; },
    rescale(scale) { this.scale = scale; this.width *= scale; this.height *= scale; },
    remove() { this.removed = true; } }, props);
}
function createSource(id, x) {
  return nodeBase({ id, name: 'Test image ' + id, type: 'FRAME',
    absoluteBoundingBox: { x, y: 70, width: 1200, height: 900 },
    async exportAsync(settings) { this.lastExport = settings; this.exports = (this.exports || 0) + 1; return pngHeader(1200, 900); } });
}
// Turns a source into a replaceable image rectangle.
function makeReplaceable(node, fills) {
  return Object.assign(node, { type: 'RECTANGLE', width: 1200, height: 900, rotation: 0,
    fills: fills || [{ type: 'IMAGE', imageHash: 'original', scaleMode: 'FILL' }] });
}
function createHost(onSend) {
  const messages = [], nodes = [], events = {}, undo = [], notifications = [];
  const images = new Map();
  const source = createSource('src:1', 40);
  const extra = createSource('src:2', 2000);
  const page = { id: 'page:1', selection: [source], appendChild(node) { node.parent = this; } };
  const register = node => { nodes.push(node); return node; };
  const figma = { mixed: Symbol('mixed'),
    root: { setRelaunchData(data) { figma.root.relaunch = data; } },
    currentPage: page, ui: { postMessage(message) { messages.push(message); if (onSend) onSend(message); } },
    viewport: { center: { x: 500, y: 500 }, scrollAndZoomIntoView(selected) { figma.revealed = selected; } },
    showUI(html, config) { figma.config = config; },
    async getNodeByIdAsync(id) { return [source, extra, ...nodes].find(n => n.id === id) || null; },
    createImage(bytes) {
      if (figma.imageError) throw new Error('Bad PNG');
      const hash = 'hash-' + images.size + '-' + bytes.length;
      images.set(hash, bytes); return { hash };
    },
    getImageByHash(hash) { return images.has(hash) ? { hash, async getBytesAsync() { return images.get(hash); } } : null; },
    createRectangle() {
      const node = register(nodeBase({ id: 'output:' + nodes.length, type: 'RECTANGLE', rotation: 0, fills: [] }));
      if (figma.resizeError) node.resize = () => { throw new Error('Resize failed'); };
      return node;
    },
    createFrame() { return register(nodeBase({ id: 'output:' + nodes.length, type: 'FRAME', children: [], fills: [],
      appendChild(child) { this.children.push(child); child.parent = this; } })); },
    createNodeFromSvg(svg) {
      const frame = figma.createFrame(); frame.svg = svg;
      const size = svg.match(/width="(\d+)" height="(\d+)"/); frame.resize(Number(size[1]), Number(size[2]));
      frame.children.push({ type: 'VECTOR' }); return frame;
    },
    createText() {
      return { type: 'TEXT', width: 0, rangeFills: [],
        set characters(value) { this._characters = value; this.width = Math.max(...value.split('\n').map(r => r.length)) * this.fontSize * 0.62; },
        get characters() { return this._characters; },
        setRangeFills(start, end, fills) { this.rangeFills.push({ start, end, fills }); } };
    },
    async listAvailableFontsAsync() { return [{ fontName: { family: 'Roboto Mono', style: 'Bold' } }]; },
    async loadFontAsync(font) { figma.loadedFont = font; },
    notify(message) { notifications.push(message); }, commitUndo() { undo.push(true); },
    on(name, callback) { events[name] = callback; }
  };
  const context = vm.createContext({ figma, __html__: '<html></html>', Uint8Array, Array, Map, Error,
    Number, JSON, Math, String, Symbol, Object, console });
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../code.js'), 'utf8'), context);
  return { figma, source, extra, messages, nodes, events, undo, notifications, images,
    last(type) { return messages.filter(m => m.type === type).at(-1); },
    send(message) { return figma.ui.onmessage(message); } };
}
module.exports = { createHost, pngHeader, makeReplaceable };
