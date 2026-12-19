// M01 回帰テスト基準: 中立10条件の描画ハッシュを固定し、再実行で照合する。
//
//   node test/m01-baseline.test.mjs            基準マニフェストと照合（既定）
//   node test/m01-baseline.test.mjs --update   マニフェストを再生成する
//   node test/m01-baseline.test.mjs --dump DIR 各条件のPNGを DIR へ書き出す（目視確認用）
//
// 条件（方針書 §4.2）: Canvas 864x1152、ヨー -45/-22.5/0/22.5/45°、
// ジャケットON/OFF、表情通常、回転倍率1、編集OFF、揺れOFF、
// 保存済み補正なし、モーション入力中立。計10条件。
//
// 描画は src/rig.js 本体を Node 仮想DOM でそのまま実行し、実際に描画される
// 面（draw() -> raster -> ctx.putImageData の 864x1152 RGBA）を通す。
// RigCore.setViewAngle / setCoat という公開経路で条件を設定する。
// 近似（cos横圧縮など）は使わない。rig.js 本体は変更していない。
//
// 時刻依存要素の固定方法:
// - 正面の呼吸・瞬き（idleMotion）OFF（index.html 既定）。OFF の間
//   createPose/getBlink（Math.random 使用）の待機ポーズ経路には入らず、
//   draw() の回転メッシュ描画は時刻を参照しない。
// - 物理揺れ（.phys）OFF。phys は待機ポーズ側にだけ効くが、条件として切る。
// - 上半身・揺れ試作（body-breathing/hair/clothes/lace）全てOFF（既定）。
//   bodyPreviewOn() が偽になり bodyOutput は素通し、bodyLayerWarp は null。
// - 表情は RigFace.set で通常・視線/瞬き/眉/口すべて0・自動まばたきOFFに固定。
//   中立では rfEyes/rfBrows/rfMouth/rfBlush がすべて null を返し、
//   顔パーツのソースは差し替わらない。rfTick も変化なしになる。
// - requestAnimationFrame は呼ばないスタブにする。animate は初期化時に
//   1回だけ走り、中立条件では再描画しない。ブラウザで測る場合は
//   setViewAngle 直後、次のフレーム前に同期取得することと等価。
// - localStorage は空（保存済み補正なし）。編集（.adjust）は閉じたまま。
// - 左の毛束の試作（.leftTempleSwitch）は index.html 既定のONのまま。
//   条件表に無い項目なので、既定状態を基準としてマニフェストに明記する。
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const MANIFEST = path.join(ROOT, 'test', 'm01-baseline.json');
const W = 864, H = 1152;
const YAWS = [-45, -22.5, 0, 22.5, 45];
const CONDITIONS = YAWS.flatMap((yaw) => [true, false].map((coat) => ({ yaw, coat })));

// ---------- PNG デコード（assets は RGBA8 と 1bit グレーマスクのみ） ----------
const pngCache = new Map();
function decodePNG(buf) {
  if (buf.readUInt32BE(0) !== 0x89504e47) throw new Error('not png');
  let off = 8, w, h, bitDepth, colorType, interlace;
  const idat = [];
  while (off < buf.length) {
    const len = buf.readUInt32BE(off);
    const type = buf.toString('ascii', off + 4, off + 8);
    const data = buf.subarray(off + 8, off + 8 + len);
    if (type === 'IHDR') {
      w = data.readUInt32BE(0); h = data.readUInt32BE(4);
      bitDepth = data[8]; colorType = data[9]; interlace = data[12];
    } else if (type === 'IDAT') idat.push(data);
    else if (type === 'IEND') break;
    off += 12 + len;
  }
  if (interlace !== 0) throw new Error('interlaced png unsupported');
  const raw = zlib.inflateSync(Buffer.concat(idat));
  const channels = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }[colorType];
  if (channels == null) throw new Error('colorType ' + colorType);
  const bpp = Math.max(1, (channels * bitDepth) / 8);
  const rowBytes = Math.ceil((w * channels * bitDepth) / 8);
  const rows = [];
  let p = 0, prev = Buffer.alloc(rowBytes);
  for (let y = 0; y < h; y++) {
    const filter = raw[p++];
    const row = Buffer.from(raw.subarray(p, p + rowBytes)); p += rowBytes;
    for (let i = 0; i < rowBytes; i++) {
      const a = i >= bpp ? row[i - bpp] : 0;
      const b = prev[i];
      const c = i >= bpp ? prev[i - bpp] : 0;
      let v = row[i];
      if (filter === 1) v = (v + a) & 255;
      else if (filter === 2) v = (v + b) & 255;
      else if (filter === 3) v = (v + ((a + b) >> 1)) & 255;
      else if (filter === 4) {
        const pa = Math.abs(b - c), pb = Math.abs(a - c), pc = Math.abs(a + b - 2 * c);
        v = (v + (pa <= pb && pa <= pc ? a : pb <= pc ? b : c)) & 255;
      } else if (filter !== 0) throw new Error('filter ' + filter);
      row[i] = v;
    }
    rows.push(row); prev = row;
  }
  const out = new Uint8ClampedArray(w * h * 4);
  const maxVal = (1 << bitDepth) - 1;
  for (let y = 0; y < h; y++) {
    const row = rows[y];
    for (let x = 0; x < w; x++) {
      const o = (y * w + x) * 4;
      if (bitDepth === 8) {
        const s = x * channels;
        if (colorType === 6) { out[o] = row[s]; out[o + 1] = row[s + 1]; out[o + 2] = row[s + 2]; out[o + 3] = row[s + 3]; }
        else if (colorType === 2) { out[o] = row[s]; out[o + 1] = row[s + 1]; out[o + 2] = row[s + 2]; out[o + 3] = 255; }
        else if (colorType === 4) { out[o] = out[o + 1] = out[o + 2] = row[s]; out[o + 3] = row[s + 1]; }
        else { out[o] = out[o + 1] = out[o + 2] = row[s]; out[o + 3] = 255; }
      } else {
        const bitPos = x * bitDepth;
        const byte = row[bitPos >> 3];
        const shift = 8 - bitDepth - (bitPos & 7);
        const v = ((byte >> shift) & maxVal) * 255 / maxVal;
        out[o] = out[o + 1] = out[o + 2] = v; out[o + 3] = 255;
      }
    }
  }
  return { w, h, data: out };
}
function decodeAsset(url) {
  let hit = pngCache.get(url);
  if (!hit) {
    hit = decodePNG(fs.readFileSync(path.join(ROOT, url.replace(/^\.\//, ''))));
    pngCache.set(url, hit);
  }
  return hit;
}

// ---------- PNG エンコード（--dump の目視確認用） ----------
const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
function crc32(buf) {
  let c = 0xffffffff;
  for (const b of buf) c = CRC_TABLE[(c ^ b) & 255] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function encodePNG(rgba, w, h) {
  const chunk = (type, data) => {
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type), data]);
    const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(body));
    return Buffer.concat([len, body, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8; ihdr[9] = 6;
  const raw = Buffer.alloc(h * (1 + w * 4));
  for (let y = 0; y < h; y++)
    raw.set(rgba.subarray(y * w * 4, (y + 1) * w * 4), y * (1 + w * 4) + 1);
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

// ---------- DOM モック（index.html の panel 構造・既定値に対応） ----------
class El {
  constructor(tag) {
    this.tagName = tag.toUpperCase();
    this.children = [];
    this.parent = null;
    this._class = new Set();
    this.style = { setProperty() {} };
    this._text = '';
    this.value = '';
    this.checked = false;
    this.disabled = false;
    this.open = false;
    this._attrs = {};
    this._listeners = {};
  }
  get className() { return [...this._class].join(' '); }
  set className(v) { this._class = new Set(String(v).split(/\s+/).filter(Boolean)); }
  get classList() {
    const s = this._class;
    return {
      add: (...c) => c.forEach((x) => s.add(x)),
      remove: (...c) => c.forEach((x) => s.delete(x)),
      toggle: (c) => (s.has(c) ? s.delete(c) : s.add(c)),
      contains: (c) => s.has(c),
    };
  }
  get textContent() { return this._text + this.children.map((c) => c.textContent || '').join(''); }
  set textContent(v) { this._text = String(v); if (v === '') this.children = []; }
  set innerHTML(v) { this._html = String(v); this.children = []; }
  get innerHTML() { return this._html || ''; }
  append(...nodes) {
    for (const n of nodes) {
      if (typeof n === 'string') { this._text += n; continue; }
      n.parent = this; this.children.push(n);
    }
  }
  appendChild(n) { this.append(n); return n; }
  add(n) { this.append(n); }
  setAttribute(k, v) { this._attrs[k] = String(v); }
  getAttribute(k) { return this._attrs[k] ?? null; }
  addEventListener(type, fn) { (this._listeners[type] ??= []).push(fn); }
  removeEventListener() {}
  setPointerCapture() {}
  releasePointerCapture() {}
  click() { this.onclick?.(); }
  focus() {}
  getBoundingClientRect() { return { left: 0, top: 0, width: 600, height: 400, right: 600, bottom: 400 }; }
  get previousElementSibling() {
    if (!this.parent) return this._prev || null;
    const i = this.parent.children.indexOf(this);
    return i > 0 ? this.parent.children[i - 1] : null;
  }
  get nextElementSibling() {
    if (!this.parent) return null;
    const i = this.parent.children.indexOf(this);
    return this.parent.children[i + 1] || null;
  }
  descendants(out = []) {
    for (const c of this.children) { out.push(c); c.descendants(out); }
    return out;
  }
  matchesPart(part) {
    const [tag, cls] = part.startsWith('.') ? [null, part.slice(1)] : part.split('.');
    if (tag && this.tagName !== tag.toUpperCase()) return false;
    if (cls && !this._class.has(cls)) return false;
    return true;
  }
  matchesSelector(sel) {
    const parts = sel.trim().split(/\s+/);
    if (!this.matchesPart(parts[parts.length - 1])) return false;
    let node = this.parent;
    for (let i = parts.length - 2; i >= 0; i--) {
      while (node && !node.matchesPart(parts[i])) node = node.parent;
      if (!node) return false;
      node = node.parent;
    }
    return true;
  }
  querySelectorAll(sel) { return this.descendants().filter((e) => e.matchesSelector(sel)); }
  querySelector(sel) { return this.querySelectorAll(sel)[0] || null; }
  closest(sel) {
    let node = this;
    while (node) { if (node.matchesPart(sel)) return node; node = node.parent; }
    return null;
  }
}

class Ctx {
  constructor(canvas) {
    this.canvas = canvas;
    this.fillStyle = '#000'; this.strokeStyle = '#000';
    this.globalAlpha = 1; this.lineWidth = 1; this.font = '';
    return new Proxy(this, {
      get(t, p) {
        if (p in t) return t[p];
        return () => undefined;
      },
      set(t, p, v) { t[p] = v; return true; },
    });
  }
  _ensure() {
    const c = this.canvas;
    if (!c._pixels || c._pw !== c.width || c._ph !== c.height) {
      c._pixels = new Uint8ClampedArray(c.width * c.height * 4);
      c._pw = c.width; c._ph = c.height;
    }
  }
  createImageData(w, h) {
    if (typeof w === 'object') { h = w.height; w = w.width; }
    return { data: new Uint8ClampedArray(w * h * 4), width: w, height: h };
  }
  putImageData(img, dx = 0, dy = 0) {
    this._ensure();
    const c = this.canvas;
    for (let y = 0; y < img.height; y++) {
      const ty = y + dy;
      if (ty < 0 || ty >= c.height) continue;
      const src = img.data.subarray(y * img.width * 4, (y + 1) * img.width * 4);
      c._pixels.set(src.subarray(0, Math.min(src.length, (c.width - dx) * 4)), (ty * c.width + dx) * 4);
    }
    c._putCount = (c._putCount || 0) + 1;
    if (c.width === W && c.height === H) c._lastFrame = new Uint8ClampedArray(c._pixels);
  }
  getImageData(x, y, w, h) {
    const c = this.canvas;
    const out = new Uint8ClampedArray(w * h * 4);
    if (c._pixels) {
      for (let j = 0; j < h; j++) {
        const sy = y + j;
        if (sy < 0 || sy >= c.height) continue;
        out.set(c._pixels.subarray((sy * c.width + x) * 4, (sy * c.width + x + w) * 4), j * w * 4);
      }
    }
    return { data: out, width: w, height: h };
  }
  clearRect(x, y, w, h) {
    const c = this.canvas;
    if (!c._pixels) return;
    for (let j = Math.max(0, y); j < Math.min(c.height, y + h); j++)
      c._pixels.fill(0, (j * c.width + Math.max(0, x)) * 4, (j * c.width + Math.min(c.width, x + w)) * 4);
  }
  drawImage(src, ...a) {
    // decode() の等倍コピーが主用途。最近傍 + src-over。
    const sp = src?._pixels || src?.data;
    const sw = src?.width || src?.w, sh = src?.height || src?.h;
    if (!sp || !sw) return;
    let sx = 0, sy = 0, sWid = sw, sHei = sh, dx, dy, dWid = sw, dHei = sh;
    if (a.length === 2) [dx, dy] = a;
    else if (a.length === 4) [dx, dy, dWid, dHei] = a;
    else if (a.length === 8) [sx, sy, sWid, sHei, dx, dy, dWid, dHei] = a;
    else return;
    this._ensure();
    const c = this.canvas;
    for (let j = 0; j < dHei; j++) {
      const ty = Math.round(dy + j);
      if (ty < 0 || ty >= c.height) continue;
      const srcY = Math.min(sh - 1, Math.max(0, Math.floor(sy + (j + 0.5) * sHei / dHei)));
      for (let i = 0; i < dWid; i++) {
        const tx = Math.round(dx + i);
        if (tx < 0 || tx >= c.width) continue;
        const srcX = Math.min(sw - 1, Math.max(0, Math.floor(sx + (i + 0.5) * sWid / dWid)));
        const s = (srcY * sw + srcX) * 4, d = (ty * c.width + tx) * 4;
        const sa = sp[s + 3] / 255;
        if (sa === 0) continue;
        if (sa === 1 || c._pixels[d + 3] === 0) {
          c._pixels[d] = sp[s]; c._pixels[d + 1] = sp[s + 1];
          c._pixels[d + 2] = sp[s + 2]; c._pixels[d + 3] = sp[s + 3];
        } else {
          const da = c._pixels[d + 3] / 255, oa = sa + da * (1 - sa);
          for (let k = 0; k < 3; k++)
            c._pixels[d + k] = (sp[s + k] * sa + c._pixels[d + k] * da * (1 - sa)) / oa;
          c._pixels[d + 3] = oa * 255;
        }
      }
    }
  }
}

function makeCanvas(w, h) {
  const c = new El('canvas');
  c.width = w; c.height = h;
  c._pixels = null; c._putCount = 0; c._lastFrame = null;
  const ctx = new Ctx(c);
  c.getContext = () => ctx;
  return c;
}
class MockImage {
  constructor() {
    this.width = 0; this.height = 0;
    this.naturalWidth = 0; this.naturalHeight = 0;
    this.complete = false; this._pixels = null; this.onload = null;
  }
  set src(v) {
    this._src = v;
    const { w, h, data } = decodeAsset(v);
    this.width = this.naturalWidth = w;
    this.height = this.naturalHeight = h;
    this._pixels = data;
    this.complete = true;
  }
  get src() { return this._src; }
  async decode() { if (!this.complete) throw new Error('image not loaded: ' + this._src); }
}
class MockImageData {
  constructor(data, w, h) {
    if (typeof data === 'number') { this.width = data; this.height = w; this.data = new Uint8ClampedArray(data * w * 4); }
    else { this.data = data; this.width = w; this.height = h; }
  }
}
class MockOption extends El {
  constructor(text, value) { super('option'); this._text = text; this.value = value; }
}
class MockStorage {
  constructor() { this.map = new Map(); }
  getItem(k) { return this.map.has(k) ? this.map.get(k) : null; }
  setItem(k, v) { this.map.set(k, String(v)); }
  removeItem(k) { this.map.delete(k); }
  clear() { this.map.clear(); }
}

function el(tag, cls, props = {}, children = []) {
  const e = tag === 'canvas' ? makeCanvas(props.width || 600, props.height || 400) : new El(tag);
  if (cls) e.className = cls;
  Object.assign(e, props);
  e.append(...children);
  return e;
}
// index.html の panel。input の並び順は rig.js の destructuring に対応する:
// [angle, mode, regions, labels, bones, idleMotion, turnGain, coat, ...]
function makePanel() {
  const editor = el('details', 'adjust', {}, [
    el('summary'),
    el('div', 'keys'),
    el('select'),
    el('canvas', '', { width: 600, height: 400 }),
    el('input', 'pan', { type: 'checkbox' }),
    el('div', 'controls'),
    el('input', 'file', { type: 'file' }),
    el('div', 'actions', {}, [el('button'), el('button'), el('button')]),
    el('small'),
  ]);
  return el('div', 'rig39-tools', {}, [
    el('output'),
    el('strong'),
    el('div', '', {}, [el('input', '', { type: 'range', value: '0' }), el('button')]),
    el('label', '', {}, [el('input', '', { type: 'checkbox' })]), // 特徴点 mode
    el('label', '', {}, [el('input', '', { type: 'checkbox' })]), // 領域 regions
    el('label', '', {}, [el('input', '', { type: 'checkbox' })]), // 点名 labels
    el('label', '', {}, [el('input', '', { type: 'checkbox' })]), // 骨格 bones
    el('label', '', {}, [el('input', '', { type: 'checkbox' })]), // 正面の呼吸・瞬き idleMotion
    el('label', '', {}, [el('input', 'turnGain', { type: 'range', value: '1' }), el('span', 'gainText')]),
    el('label', '', {}, [el('input', 'coat', { type: 'checkbox', checked: true })]),
    el('details', 'faceControls', {}, [el('summary')]),
    el('label', '', {}, [el('input', 'phys', { type: 'checkbox', checked: true })]),
    el('nav'),
    editor,
    el('label', '', {}, [el('input', 'leftTempleSwitch', { type: 'checkbox', checked: true })]),
    el('button', 'key60mid'),
    el('button', 'compare58'),
    el('details', 'body-motion', {}, [
      el('input', 'body-breathing', { type: 'checkbox' }),
      el('input', 'body-hair', { type: 'checkbox' }),
      el('input', 'body-clothes', { type: 'checkbox' }),
      el('input', 'body-lace', { type: 'checkbox' }),
    ]),
    el('div', 'scores'),
  ]);
}

// rig.js を新規インスタンスとして起動し、M01条件で10条件を描画する。
export async function bootRig(configure) {
  const panel = makePanel();
  const canvas = makeCanvas(W, H);
  canvas._prev = panel;
  const sandbox = {
    document: {
      currentScript: { previousElementSibling: canvas },
      createElement: (tag) => (tag === 'canvas' ? makeCanvas(0, 0) : new El(tag)),
    },
    localStorage: new MockStorage(), // 保存済み補正なし
    Image: MockImage,
    ImageData: MockImageData,
    Option: MockOption,
    Blob,
    URL: { createObjectURL: () => 'blob:mock', revokeObjectURL() {} },
    URLSearchParams,
    location: { search: '' },
    navigator: {},
    requestAnimationFrame: () => 1, // 時刻駆動の再描画を止める（冒頭コメント参照）
    performance,
    console,
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    structuredClone,
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  sandbox.addEventListener = () => {};
  configure?.(sandbox);
  vm.createContext(sandbox);
  const code = fs.readFileSync(path.join(ROOT, 'src', 'rig.js'), 'utf8');
  vm.runInContext(code, sandbox, { filename: 'src/rig.js' });

  const scores = panel.querySelector('.scores');
  for (let i = 0; i < 600 && !sandbox.RigCore?.getState().ready; i++) {
    if (scores.textContent.includes('初期化エラー')) throw new Error(scores.textContent);
    await new Promise((r) => setTimeout(r, 50));
  }
  assert.equal(sandbox.RigCore.getState().ready, true, 'rig did not become ready');

  return {panel, canvas, sandbox};
}

async function renderBaseline() {
  const {panel, canvas, sandbox} = await bootRig();
  // M01条件の固定: 揺れOFF・表情通常・倍率1・編集OFFは panel 既定の確認込み。
  const phys = panel.querySelector('.phys');
  phys.checked = false;
  phys.onchange(); // physOn=false, resetPhys()
  assert.equal(panel.querySelector('.turnGain').value, '1');
  assert.equal(panel.querySelector('.adjust').open, false);
  assert.equal(panel.querySelector('.leftTempleSwitch').checked, true);
  for (const k of ['breathing', 'hair', 'clothes', 'lace'])
    assert.equal(panel.querySelector('.body-' + k).checked, false, 'body sway must be off: ' + k);
  const face = sandbox.RigFace.set(
    { expression: 'normal', gazeX: 0, gazeY: 0, blinkL: 0, blinkR: 0, browL: 0, browR: 0, audio: 0, autoBlink: false },
    { draw: false },
  );
  assert.equal(face.expression, 'normal');
  assert.equal(face.autoBlink, false);

  const frames = [];
  for (const { yaw, coat } of CONDITIONS) {
    sandbox.RigCore.setCoat(coat);
    const before = canvas._putCount;
    const applied = sandbox.RigCore.setViewAngle(yaw); // モーション入力中立（externalWaist解除）
    assert.equal(applied, yaw);
    assert.ok(canvas._putCount > before, `no draw at yaw=${yaw} coat=${coat}`);
    const state = sandbox.RigCore.getState();
    assert.equal(state.angle, yaw);
    assert.equal(state.coat, coat);
    assert.equal(state.externalWaist.active, false);
    const frame = new Uint8ClampedArray(canvas._lastFrame);
    assert.equal(frame.length, W * H * 4);
    let opaque = 0;
    for (let i = 3; i < frame.length; i += 4) if (frame[i] >= 128) opaque++;
    assert.ok(opaque > 50000, `frame looks blank at yaw=${yaw} coat=${coat}: opaque=${opaque}`);
    frames.push({
      yaw, coat, frame, opaque,
      sha256: crypto.createHash('sha256').update(frame).digest('hex'),
    });
  }
  return { frames, rigVersion: sandbox.RigCore.version };
}

function diffPixels(a, b) {
  let diff = 0;
  for (let i = 0; i < a.length; i += 4)
    if (a[i] !== b[i] || a[i + 1] !== b[i + 1] || a[i + 2] !== b[i + 2] || a[i + 3] !== b[i + 3]) diff++;
  return diff;
}

if (import.meta.main) {
const args = process.argv.slice(2);
const update = args.includes('--update');
const dumpIdx = args.indexOf('--dump');
const dumpDir = dumpIdx >= 0 ? args[dumpIdx + 1] : null;

// 同一環境・同一条件で2回取得（rig.js を2回新規起動）し、RGBA差分0pxを確認する。
const pass1 = await renderBaseline();
const pass2 = await renderBaseline();
for (let i = 0; i < CONDITIONS.length; i++) {
  const a = pass1.frames[i], b = pass2.frames[i];
  const diff = diffPixels(a.frame, b.frame);
  assert.equal(diff, 0, `repeat render differs: yaw=${a.yaw} coat=${a.coat} diff=${diff}px`);
  assert.equal(a.sha256, b.sha256);
}
// 条件が実際に効いていること（ヨー・衣装で絵が変わる）
assert.equal(new Set(pass1.frames.map((f) => f.sha256)).size, CONDITIONS.length,
  'all 10 conditions must render differently');

if (dumpDir) {
  fs.mkdirSync(dumpDir, { recursive: true });
  for (const f of pass1.frames) {
    const name = `yaw${String(f.yaw).replace('-', 'm').replace('.', 'p')}-coat${f.coat ? 'on' : 'off'}.png`;
    fs.writeFileSync(path.join(dumpDir, name), encodePNG(f.frame, W, H));
  }
  console.log('dumped PNGs to ' + dumpDir);
}

const manifest = {
  task: 'M01',
  description: 'Neutral-pose regression baseline: 10 conditions, RGBA sha256 of the 864x1152 putImageData frame.',
  canvas: { width: W, height: H },
  fixed: {
    expression: 'normal (gaze/blink/brow/audio all 0, autoBlink off)',
    turnGain: 1,
    editor: 'closed (.adjust details open=false; mode/regions/labels/bones off)',
    sway: 'off (.phys unchecked; body-breathing/hair/clothes/lace unchecked)',
    idleMotion: 'off (front breathing/blink unchecked; no time-dependent pose)',
    savedCorrections: 'none (empty localStorage)',
    motionInput: 'neutral (RigCore.setViewAngle, externalWaist inactive)',
    leftTempleSwitch: 'on (index.html default; not in the condition table, recorded here)',
    capture: 'synchronous after setViewAngle, before any animation frame',
  },
  rigVersion: pass1.rigVersion,
  environment: { node: process.version, platform: process.platform, arch: process.arch },
  conditions: pass1.frames.map(({ yaw, coat, sha256, opaque }) => ({ yaw, coat, sha256, opaquePixels: opaque })),
};

if (update) {
  fs.writeFileSync(MANIFEST, JSON.stringify(manifest, null, 2) + '\n');
  console.log('m01-baseline: manifest updated (' + path.relative(ROOT, MANIFEST) + ')');
} else {
  const expected = JSON.parse(fs.readFileSync(MANIFEST, 'utf8'));
  assert.equal(expected.conditions.length, CONDITIONS.length);
  for (let i = 0; i < CONDITIONS.length; i++) {
    const got = manifest.conditions[i], want = expected.conditions[i];
    assert.equal(got.yaw, want.yaw);
    assert.equal(got.coat, want.coat);
    assert.equal(got.sha256, want.sha256,
      `baseline mismatch yaw=${got.yaw} coat=${got.coat}\n  got  ${got.sha256}\n  want ${want.sha256}\n` +
      'If this change is intentional, re-run with --update and review the diff.');
  }
  console.log('m01-baseline: 10 conditions match manifest, repeat render RGBA diff 0px');
}
for (const c of manifest.conditions)
  console.log(`  yaw=${String(c.yaw).padStart(5)} coat=${c.coat ? 'on ' : 'off'} sha256=${c.sha256.slice(0, 16)} opaque=${c.opaquePixels}`);
}
