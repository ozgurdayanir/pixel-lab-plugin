const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');
function pngHeader(width, height) {
  const bytes = new Uint8Array(24);
  bytes.set([137,80,78,71,13,10,26,10,0,0,0,13,73,72,68,82]);
  const view = new DataView(bytes.buffer); view.setUint32(16, width); view.setUint32(20, height);
  return bytes;
}
function createHost(onSend) {
  const messages = [], nodes = [], events = {}, undo = [], notifications = [];
  const source = { id: 'src:1', name: 'Test image', removed: false,
    absoluteBoundingBox: { x: 40, y: 70, width: 1200, height: 900 },
    async exportAsync(settings) { source.lastExport = settings; return pngHeader(1200, 900); } };
  const page = { id: 'page:1', selection: [source], appendChild(node) { node.parent = this; } };
  const figma = { mixed: Symbol('mixed'),
    root: { setRelaunchData(data) { figma.root.relaunch = data; } },
    currentPage: page, ui: { postMessage(message) { messages.push(message); if (onSend) onSend(message); } },
    viewport: { center: { x: 500, y: 500 }, scrollAndZoomIntoView(selected) { figma.revealed = selected; } },
    showUI(html, config) { figma.config = config; },
    async getNodeByIdAsync(id) { return id === source.id ? source : null; },
    createImage(bytes) { if (figma.imageError) throw new Error('Bad PNG'); return { hash: 'hash-' + bytes.length }; },
    createRectangle() {
      const node = { id: 'output:' + nodes.length, removed: false,
        resize(w, h) { this.width = w; this.height = h; },
        setPluginData(key, value) { this[key] = value; },
        setRelaunchData(data) { this.relaunch = data; },
        remove() { this.removed = true; } };
      if (figma.resizeError) node.resize = () => { throw new Error('Resize failed'); };
      nodes.push(node); return node;
    },
    notify(message) { notifications.push(message); }, commitUndo() { undo.push(true); },
    on(name, callback) { events[name] = callback; }
  };
  const context = vm.createContext({ figma, __html__: '<html></html>', Uint8Array, Array, Map, Error,
    Number, JSON, Math, String, Symbol, console });
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../code.js'), 'utf8'), context);
  return { figma, source, messages, nodes, events, undo, notifications,
    send(message) { return figma.ui.onmessage(message); } };
}
module.exports = { createHost, pngHeader };
