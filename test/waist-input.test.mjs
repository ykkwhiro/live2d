// 腰入力モジュールの単体確認: node test/waist-input.test.mjs
import assert from 'node:assert/strict';
import { rigWaistInput, toRigWaistMessage, applyWaistInput } from '../src/waist-input.mjs';

// ヨーは±45°で止まる
assert.equal(rigWaistInput({ yawDeg: 108 }).viewAngleDeg, 45);
assert.equal(rigWaistInput({ yawDeg: -66 }).viewAngleDeg, -45);
assert.equal(rigWaistInput({ yawDeg: 22.5 }).viewAngleDeg, 22.5);
assert.equal(rigWaistInput({ yawDeg: 108 }).rawYawDeg, 108);

// ピッチ・ロールも範囲内
assert.equal(rigWaistInput({ pitchDeg: 116 }).pitchDeg, 60);
assert.equal(rigWaistInput({ pitchDeg: -40 }).pitchDeg, -20);
assert.equal(rigWaistInput({ rollDeg: 90 }).rollDeg, 30);

// 欠けた項目・NaNは0になる
const empty = rigWaistInput({});
assert.deepEqual(
  [empty.viewAngleDeg, empty.pitchDeg, empty.rollDeg],
  [0, 0, 0],
);
assert.equal(rigWaistInput({ yawDeg: NaN }).viewAngleDeg, 0);

// 平滑化: alpha 0.5 で前回値と目標の中間
const first = rigWaistInput({ yawDeg: 0 });
const second = rigWaistInput({ yawDeg: 40 }, first.state, 0.5);
assert.equal(second.viewAngleDeg, 20);
const third = rigWaistInput({ yawDeg: 40 }, second.state, 0.5);
assert.equal(third.viewAngleDeg, 30);

// postMessage 形式
assert.deepEqual(toRigWaistMessage(rigWaistInput({ yawDeg: 10, pitchDeg: 5, rollDeg: -3 })), {
  type: 'rig-waist',
  viewAngleDeg: 10,
  pitchDeg: 5,
  rollDeg: -3,
});

// RigCore.setWaist へ渡る
let received = null;
const out = applyWaistInput({ setWaist: (i) => { received = i; } }, { yawDeg: 60 });
assert.equal(received.viewAngleDeg, 45);
assert.equal(out.state.viewAngleDeg, 45);

console.log('waist-input: all tests passed');
