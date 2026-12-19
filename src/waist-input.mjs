// モーション入力 -> rigコア入力 の境界。
//
// 骨格側は腰の生の向きだけを渡し、rig側は viewAngleDeg を回転パラメータとして
// 拡張レイヤーの面変形で描く（src/rig.js の RigCore.setWaist）。
// cos横圧縮の近似はこの境界を通らない。
//
// 使い方:
//   import { rigWaistInput, applyWaistInput } from './src/waist-input.mjs';
//   let state = null;
//   // 毎フレーム、骨格の腰の向き（度）を渡す。alpha は平滑化の強さ（1で即時）。
//   const out = applyWaistInput(window.RigCore, { yawDeg, pitchDeg, rollDeg }, state, 0.35);
//   state = out.state;
//
// iframe越しの場合は toRigWaistMessage() の戻り値を postMessage する。
// rig側は {type:'rig-waist', viewAngleDeg, pitchDeg, rollDeg} を受ける。

export const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

const num = (v) => (Number.isFinite(+v) ? +v : 0);

// 生の腰の向きを、rigが受けられる範囲にクランプして平滑化する。
// raw: { yawDeg, chestYawDeg, headYawDeg, pitchDeg, chestPitchDeg, rollDeg }（度、欠けた項目は0）
// state: 前回の戻り値の state（初回は null）
// alpha: 平滑化係数 0〜1（1で平滑化なし）
export function rigWaistInput(raw = {}, state = null, alpha = 1) {
  const w = {
    viewAngleDeg: clamp(num(raw.yawDeg), -45, 45),
    chestYawDeg: clamp(num(raw.chestYawDeg), -45, 45),
    headYawDeg: clamp(num(raw.headYawDeg), -45, 45),
    pitchDeg: clamp(num(raw.pitchDeg), -20, 60),
    chestPitchDeg: clamp(num(raw.chestPitchDeg), -20, 60),
    rollDeg: clamp(num(raw.rollDeg), -30, 30),
  };
  if (state && alpha < 1) {
    const a = clamp(alpha, 0, 1);
    for (const k in w) w[k] = num(state[k]) + (w[k] - num(state[k])) * a;
  }
  return { ...w, rawYawDeg: num(raw.yawDeg), state: { ...w } };
}

// postMessage 用のメッセージに変換する。
export function toRigWaistMessage(input) {
  return {
    type: 'rig-waist',
    viewAngleDeg: input.viewAngleDeg,
    pitchDeg: input.pitchDeg,
    rollDeg: input.rollDeg,
  };
}

// RigCore.setWaist へ直接渡す。戻り値の state を次回に引き継ぐ。
export function applyWaistInput(rigCore, raw, state = null, alpha = 1) {
  const input = rigWaistInput(raw, state, alpha);
  if (rigCore && typeof rigCore.setWaist === 'function') {
    rigCore.setWaist(input);
  }
  return input;
}
