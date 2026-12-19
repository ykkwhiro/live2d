// VRMAデバッグ入口。
//
// 方針（PLAN.md）: 自作モーションは持たず、モーションのデバッグはVRMAで行う。
// VRMAファイル自体は第三者の配布素材なので、このリポジトリには同梱しない。
// 各自が正規に入手した .vrma をファイル選択で読み込んで確認する。
// 出典とライセンス（商用可否・クレジット要否・再配布制限）は使う前に確認すること。
//
// 外部ライブラリ依存なし。VRMA（glTFバイナリ）から humanoid の
// hips / spine / chest の回転チャンネルだけを直接読み、腰の向きを
// waist-input.mjs 経由で RigCore.setWaist へ渡す。
// 腕・頭など腰以外の関節はまだrigへ入っていない（腰追従のみ）。

import { applyWaistInput } from './waist-input.mjs';

const DEG = 180 / Math.PI;

// ---- glTFバイナリ（.vrma）パーサ ----
export function parseVrma(buffer) {
  const view = new DataView(buffer);
  if (view.getUint32(0, true) !== 0x46546c67) throw new Error('VRMA (glTF binary) ではありません');
  let offset = 12, json = null, bin = null;
  while (offset < buffer.byteLength) {
    const len = view.getUint32(offset, true);
    const type = view.getUint32(offset + 4, true);
    const chunk = buffer.slice(offset + 8, offset + 8 + len);
    if (type === 0x4e4f534a) json = JSON.parse(new TextDecoder().decode(chunk));
    else if (type === 0x004e4942) bin = chunk;
    offset += 8 + len;
  }
  if (!json || !bin) throw new Error('VRMAのJSON/バイナリチャンクが読めません');
  const ext = json.extensions && json.extensions.VRMC_vrm_animation;
  if (!ext || !ext.humanoid) throw new Error('VRMC_vrm_animation がありません');
  const bones = ext.humanoid.humanBones || {};
  const anim = (json.animations || [])[0];
  if (!anim) throw new Error('アニメーションがありません');

  const readAccessor = (index) => {
    const acc = json.accessors[index];
    const bv = json.bufferViews[acc.bufferView];
    const comp = { 5126: Float32Array, 5123: Uint16Array, 5125: Uint32Array }[acc.componentType];
    if (!comp) throw new Error('未対応のaccessor型: ' + acc.componentType);
    const size = { SCALAR: 1, VEC3: 3, VEC4: 4 }[acc.type];
    const start = (bv.byteOffset || 0) + (acc.byteOffset || 0);
    const stride = bv.byteStride || comp.BYTES_PER_ELEMENT * size;
    const out = [];
    const dv = new DataView(bin);
    for (let i = 0; i < acc.count; i++) {
      const row = [];
      for (let c = 0; c < size; c++) {
        const at = start + i * stride + c * comp.BYTES_PER_ELEMENT;
        row.push(comp === Float32Array ? dv.getFloat32(at, true)
          : comp === Uint16Array ? dv.getUint16(at, true) : dv.getUint32(at, true));
      }
      out.push(size === 1 ? row[0] : row);
    }
    return out;
  };

  const track = (boneName) => {
    const bone = bones[boneName];
    if (!bone) return null;
    const ch = anim.channels.find(c => c.target.node === bone.node && c.target.path === 'rotation');
    if (!ch) return null;
    const sampler = anim.samplers[ch.sampler];
    const times = readAccessor(sampler.input);
    const quats = readAccessor(sampler.output); // [x,y,z,w]
    return { times, quats, duration: times[times.length - 1] || 0 };
  };

  const hips = track('hips');
  if (!hips) throw new Error('hips の回転チャンネルがありません');
  return {
    name: anim.name || '',
    duration: hips.duration,
    hips,
    spine: track('spine'),
    chest: track('chest') || track('upperChest'),
  };
}

const qmul = (a, b) => [
  a[3]*b[0] + a[0]*b[3] + a[1]*b[2] - a[2]*b[1],
  a[3]*b[1] - a[0]*b[2] + a[1]*b[3] + a[2]*b[0],
  a[3]*b[2] + a[0]*b[1] - a[1]*b[0] + a[2]*b[3],
  a[3]*b[3] - a[0]*b[0] - a[1]*b[1] - a[2]*b[2],
];

function sampleTrack(track, t) {
  if (!track) return [0, 0, 0, 1];
  const { times, quats } = track;
  if (t <= times[0]) return quats[0];
  if (t >= times[times.length - 1]) return quats[quats.length - 1];
  let lo = 0, hi = times.length - 1;
  while (hi - lo > 1) { const mid = (lo + hi) >> 1; (times[mid] <= t ? lo = mid : hi = mid); }
  const f = (t - times[lo]) / Math.max(1e-6, times[hi] - times[lo]);
  let [ax, ay, az, aw] = quats[lo];
  let [bx, by, bz, bw] = quats[hi];
  if (ax*bx + ay*by + az*bz + aw*bw < 0) { bx = -bx; by = -by; bz = -bz; bw = -bw; }
  const q = [ax+(bx-ax)*f, ay+(by-ay)*f, az+(bz-az)*f, aw+(bw-aw)*f];
  const n = Math.hypot(...q) || 1;
  return q.map(v => v / n);
}

// クォータニオン [x,y,z,w] をヨー(Y)・ピッチ(X)・ロール(Z) の度に変換する。
export function quatToYawPitchRoll([x, y, z, w]) {
  const yaw = Math.atan2(2 * (w*y + x*z), 1 - 2 * (y*y + x*x));
  const pitch = Math.asin(Math.max(-1, Math.min(1, 2 * (w*x - y*z))));
  const roll = Math.atan2(2 * (w*z + x*y), 1 - 2 * (x*x + z*z));
  return { yawDeg: yaw * DEG, pitchDeg: pitch * DEG, rollDeg: roll * DEG };
}

// 時刻 t の腰入力（waist-input.mjs が受ける形）。
export function waistAt(clip, t) {
  const hipsQ = sampleTrack(clip.hips, t);
  const hips = quatToYawPitchRoll(hipsQ);
  const chestQ = qmul(qmul(hipsQ, sampleTrack(clip.spine, t)), sampleTrack(clip.chest, t));
  const chest = quatToYawPitchRoll(chestQ);
  return {
    yawDeg: hips.yawDeg,
    pitchDeg: hips.pitchDeg,
    rollDeg: hips.rollDeg,
    chestYawDeg: chest.yawDeg,
    chestPitchDeg: chest.pitchDeg,
  };
}

// ---- ブラウザ側UI（index.html の .vrma-file / .vrma-stop / .vrma-status） ----
if (typeof document !== 'undefined') {
  const fileInput = document.querySelector('.vrma-file');
  const stopBtn = document.querySelector('.vrma-stop');
  const status = document.querySelector('.vrma-status');
  let raf = 0, state = null;
  const stop = (msg) => {
    cancelAnimationFrame(raf); raf = 0; state = null;
    if (window.RigCore) window.RigCore.setViewAngle(0);
    if (status && msg) status.textContent = msg;
  };
  if (stopBtn) stopBtn.onclick = () => stop('VRMA停止');
  if (fileInput) fileInput.onchange = async () => {
    const file = fileInput.files && fileInput.files[0];
    if (!file) return;
    try {
      const clip = parseVrma(await file.arrayBuffer());
      const start = performance.now() / 1000;
      const tick = () => {
        const t = (performance.now() / 1000 - start) % Math.max(clip.duration, 0.01);
        const out = applyWaistInput(window.RigCore, waistAt(clip, t), state, 0.5);
        state = out.state;
        if (status) status.textContent =
          `${file.name} ${t.toFixed(2)}s / ${clip.duration.toFixed(2)}s 腰ヨー ${out.rawYawDeg.toFixed(1)}°→${out.viewAngleDeg.toFixed(1)}°`;
        raf = requestAnimationFrame(tick);
      };
      cancelAnimationFrame(raf); state = null; tick();
    } catch (e) {
      stop('VRMA読み込み失敗: ' + e.message);
    }
  };
}
