// VRMAパーサの単体確認。配布VRMAは同梱しないので、合成した最小GLBで検証する。
import assert from 'node:assert';
import { parseVrma, waistAt, quatToYawPitchRoll } from '../src/vrma-debug.mjs';

const yawQuat = (deg) => [0, Math.sin(deg * Math.PI / 360), 0, Math.cos(deg * Math.PI / 360)];
assert.ok(Math.abs(quatToYawPitchRoll(yawQuat(45)).yawDeg - 45) < 1e-6);

const times = new Float32Array([0, 1]);
const quats = new Float32Array([...yawQuat(0), ...yawQuat(90)]);
const bin = new Uint8Array(times.byteLength + quats.byteLength);
bin.set(new Uint8Array(times.buffer), 0);
bin.set(new Uint8Array(quats.buffer), times.byteLength);
const json = {
  extensions: { VRMC_vrm_animation: { specVersion: '1.0', humanoid: { humanBones: { hips: { node: 0 } } } } },
  nodes: [{ name: 'hips' }],
  buffers: [{ byteLength: bin.byteLength }],
  bufferViews: [
    { buffer: 0, byteOffset: 0, byteLength: times.byteLength },
    { buffer: 0, byteOffset: times.byteLength, byteLength: quats.byteLength },
  ],
  accessors: [
    { bufferView: 0, componentType: 5126, count: 2, type: 'SCALAR' },
    { bufferView: 1, componentType: 5126, count: 2, type: 'VEC4' },
  ],
  animations: [{
    name: 'synthetic',
    samplers: [{ input: 0, output: 1 }],
    channels: [{ sampler: 0, target: { node: 0, path: 'rotation' } }],
  }],
};
const jsonBytes = new TextEncoder().encode(JSON.stringify(json));
const pad = (n) => (4 - (n % 4)) % 4;
const total = 12 + 8 + jsonBytes.length + pad(jsonBytes.length) + 8 + bin.length + pad(bin.length);
const buf = new ArrayBuffer(total);
const dv = new DataView(buf);
dv.setUint32(0, 0x46546c67, true); dv.setUint32(4, 2, true); dv.setUint32(8, total, true);
let off = 12;
dv.setUint32(off, jsonBytes.length + pad(jsonBytes.length), true);
dv.setUint32(off + 4, 0x4e4f534a, true);
new Uint8Array(buf).set(jsonBytes, off + 8);
new Uint8Array(buf).fill(0x20, off + 8 + jsonBytes.length, off + 8 + jsonBytes.length + pad(jsonBytes.length));
off += 8 + jsonBytes.length + pad(jsonBytes.length);
dv.setUint32(off, bin.length + pad(bin.length), true);
dv.setUint32(off + 4, 0x004e4942, true);
new Uint8Array(buf).set(bin, off + 8);

const clip = parseVrma(buf);
assert.equal(clip.duration, 1);
assert.ok(Math.abs(waistAt(clip, 0.5).yawDeg - 45) < 0.5);
assert.ok(Math.abs(waistAt(clip, 1).yawDeg - 90) < 0.5);
console.log('vrma-debug.test.mjs: ok');
