// VRMAパーサの単体確認。配布VRMAは同梱しないので、合成した最小GLBで検証する。
import assert from 'node:assert';
import { parseVrma, upperBodyAt, waistAt, quatToYawPitchRoll } from '../src/vrma-debug.mjs';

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
function glb(json, bin) {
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
  return buf;
}

const clip = parseVrma(glb(json, bin));
assert.equal(clip.duration, 1);
assert.ok(Math.abs(waistAt(clip, 0.5).yawDeg - 45) < 0.5);
assert.ok(Math.abs(waistAt(clip, 1).yawDeg - 90) < 0.5);

// 親の番号を子より大きくし、骨名や登録順から階層を推測できないようにする。
const names = [
  'head', 'neck', 'leftHand', 'leftLowerArm', 'leftUpperArm', 'leftShoulder',
  'rightHand', 'rightLowerArm', 'rightUpperArm', 'rightShoulder',
  'upperChest', 'chest', 'spine', 'hips',
];
const parents = [1, 10, 3, 4, 5, 10, 7, 8, 9, 10, 11, 12, 13];
function synthetic(overrides = {}) {
  const nodes = names.map(() => ({ children: [] }));
  parents.forEach((parent, i) => nodes[parent].children.push(i));
  const humanBones = {}, channels = [], samplers = [], bufferViews = [], accessors = [], data = [];
  function accessor(type, rows) {
    const index = accessors.length;
    const values = rows.flat();
    bufferViews.push({ buffer: 0, byteOffset: data.length * 4, byteLength: values.length * 4 });
    data.push(...values);
    accessors.push({ bufferView: index, componentType: 5126, count: rows.length, type });
    return index;
  }
  names.forEach((name, node) => {
    const { rest = yawQuat(0), end = rest, duration = 1, interpolation, missing } = overrides[name] ?? {};
    humanBones[name] = { node };
    nodes[node].rotation = rest;
    if (missing) return;
    channels.push({ sampler: samplers.length, target: { node, path: 'rotation' } });
    samplers.push({ input: accessor('SCALAR', [0, duration]), output: accessor('VEC4', [rest, end]), interpolation });
  });
  const bytes = new Uint8Array(new Float32Array(data).buffer);
  return parseVrma(glb({
    asset: { version: '2.0' }, nodes, buffers: [{ byteLength: bytes.length }], bufferViews, accessors,
    extensions: { VRMC_vrm_animation: { specVersion: '1.0', humanoid: { humanBones } } },
    animations: [{ channels, samplers }],
  }, bytes));
}

let maxError = 0;
function near(actual, expected) {
  maxError = Math.max(maxError, Math.abs(actual - expected));
  assert.ok(Math.abs(actual - expected) <= 0.1, `${actual} vs ${expected}`);
}
const full = synthetic(Object.fromEntries(names.map((name, i) =>
  [name, { end: yawQuat(i+1), duration: name === 'leftLowerArm' ? 4 : 1 }])));
assert.equal(full.duration, 4);
const last = upperBodyAt(full, 4);
names.forEach((name, i) => {
  assert.equal(full[name].interpolation, 'LINEAR');
  near(last[name].yawDeg, i+1);
});
near(waistAt(full, 4).chestYawDeg, 14+13+12);
// 胸と上胸は頭・両手に一度ずつ伝わり、左右の枝は混ざらない。
const torso = 14+13+12+11;
near(quatToYawPitchRoll(last.head.worldDelta).yawDeg, torso+2+1);
near(quatToYawPitchRoll(last.leftHand.worldDelta).yawDeg, torso+6+5+4+3);
near(quatToYawPitchRoll(last.rightHand.worldDelta).yawDeg, torso+10+9+8+7);
near(waistAt(clip, 0.25).yawDeg, 21.59816);
assert.equal(clip.head, null);
assert.equal(upperBodyAt(clip, 0).head, null);
const sparse = synthetic({ chest: { missing: true }, upperChest: { end: yawQuat(30) } });
assert.equal(sparse.chest, null);
near(waistAt(sparse, 1).chestYawDeg, 30);
for (const mode of ['CUBICSPLINE', 'UNKNOWN']) {
  assert.throws(() => synthetic({ neck: { interpolation: mode } }), new RegExp('neck.*'+mode));
}
const modes = synthetic({
  head: { interpolation: 'STEP', end: yawQuat(90) },
  neck: { interpolation: 'LINEAR', end: yawQuat(120) },
});
near(upperBodyAt(modes, 0.25).neck.yawDeg, 30);
near(upperBodyAt(modes, 0.999).head.yawDeg, 0);
near(upperBodyAt(modes, 1).head.yawDeg, 90);

const pitch30 = [Math.sin(Math.PI/12), 0, 0, Math.cos(Math.PI/12)];
const hierarchy = synthetic({
  hips: { rest: yawQuat(20), end: yawQuat(50) },
  neck: { rest: pitch30, missing: true },
  leftShoulder: { rest: pitch30 },
});
for (const joint of Object.values(upperBodyAt(hierarchy, 0))) {
  for (const q of [joint.localDelta, joint.worldDelta]) near(2*Math.acos(Math.min(1,q[3]))*180/Math.PI, 0);
}
const moved = upperBodyAt(hierarchy, 1);
for (const name of names) {
  near(quatToYawPitchRoll(moved[name].worldDelta).yawDeg, 30);
  near(moved[name].yawDeg, name === 'hips' ? 30 : 0);
  near(moved[name].pitchDeg, 0);
  near(moved[name].rollDeg, 0);
}
for (const [axis, field] of ['pitchDeg', 'yawDeg', 'rollDeg'].entries()) {
  const rotation = sign => [0, 1, 2, 3].map(i => i === axis ? sign*pitch30[0] : i === 3 ? pitch30[3] : 0);
  const arms = synthetic({ leftUpperArm: { end: rotation(1) }, rightUpperArm: { end: rotation(-1) } });
  const pose = upperBodyAt(arms, 1);
  near(pose.leftUpperArm[field], 30);
  near(pose.rightUpperArm[field], -30);
  near(quatToYawPitchRoll(pose.leftHand.worldDelta)[field], 30);
  near(quatToYawPitchRoll(pose.rightHand.worldDelta)[field], -30);
}
const flipped = synthetic({ head: { rest: pitch30, end: pitch30.map(v => -v) } });
for (const t of [0, 0.25, 0.5, 0.999, 1]) {
  const joint = upperBodyAt(flipped, t).head;
  assert.ok(joint.localDelta[3] > 0.999999);
  near(joint.pitchDeg, 0);
}
console.log('vrma-debug.test.mjs: ok, 14 bones, max angle error', maxError, 'deg');
