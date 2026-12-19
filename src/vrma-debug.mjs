// VRMAデバッグ入口。
//
// 方針（PLAN.md）: 自作モーションは持たず、モーションのデバッグはVRMAで行う。
// VRMAファイル自体は第三者の配布素材なので、このリポジトリには同梱しない。
// 各自が正規に入手した .vrma をファイル選択で読み込んで確認する。
// 出典とライセンス（商用可否・クレジット要否・再配布制限）は使う前に確認すること。
//
// 外部ライブラリ依存なし。VRMA（glTFバイナリ）から humanoid の
// 上半身14骨をRigCoreへ渡し、描画には従来の腰入力のみを使う。

import { rigWaistInput } from './waist-input.mjs';

const DEG = 180 / Math.PI;

const upperBones = [
  'hips', 'spine', 'chest', 'upperChest', 'neck', 'head',
  'leftShoulder', 'leftUpperArm', 'leftLowerArm', 'leftHand',
  'rightShoulder', 'rightUpperArm', 'rightLowerArm', 'rightHand',
];

const identity = [0, 0, 0, 1];
const inverse = ([x, y, z, w]) => [-x, -y, -z, w];
const dot = (a, b) => a.reduce((sum, v, i) => sum + v*b[i], 0);

function unit(q, previous) {
  const n = Math.hypot(...q);
  if (!n || !Number.isFinite(n)) throw new Error('不正な回転クォータニオン');
  const scale = dot(q, previous) < 0 ? -n : n;
  return q.map(v => v / scale);
}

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

  const parents = [];
  json.nodes.forEach((node, i) => {
    for (const child of node.children || []) parents[child] = i;
  });
  const rotations = new Map();
  for (const ch of anim.channels) {
    if (ch.target.path === 'rotation') rotations.set(ch.target.node, anim.samplers[ch.sampler]);
  }

  function readTrack(i, rest, label) {
    const sampler = rotations.get(i);
    if (!sampler) return null;
    const interpolation = sampler.interpolation ?? 'LINEAR';
    if (!['LINEAR', 'STEP'].includes(interpolation)) {
      throw new Error(label + ' の未対応補間: ' + interpolation);
    }
    const times = readAccessor(sampler.input);
    const quats = readAccessor(sampler.output);
    if (!times.length || times.length !== quats.length) throw new Error(label + ' のキー数が不正');
    // 終端・STEPでも符号が戻らないよう、読み込み時に隣接キーの半球を揃える。
    for (let k = 0; k < quats.length; k++) {
      quats[k] = unit(quats[k], k ? quats[k-1] : rest);
    }
    return { times, quats, interpolation, duration: times[times.length - 1] };
  }

  // 非humanoidの中間ノードも含め、対象の祖先だけを親から順に登録する。
  const hierarchy = new Map();
  const visiting = new Set();
  function register(i) {
    if (hierarchy.has(i)) return;
    if (visiting.has(i)) throw new Error('ノード階層が循環しています');
    visiting.add(i);
    const node = json.nodes[i];
    if (node.matrix) throw new Error('matrix形式の基準姿勢は未対応: node ' + i);
    const parent = parents[i];
    if (parent != null) register(parent);
    const rest = unit(node.rotation ?? identity, identity);
    const worldRest = qmul(hierarchy.get(parent)?.worldRest ?? identity, rest);
    const label = upperBones.find(name => bones[name]?.node === i) ?? ('node ' + i);
    hierarchy.set(i, { parent, rest, worldRest, track: readTrack(i, rest, label) });
    visiting.delete(i);
  }

  const clip = { name: anim.name || '', duration: 0, hierarchy, nodes: {} };
  for (const name of upperBones) {
    const i = bones[name]?.node;
    if (i != null) register(i);
    clip.nodes[name] = i ?? null;
    clip[name] = hierarchy.get(i)?.track ?? null;
    clip.duration = Math.max(clip.duration, clip[name]?.duration ?? 0);
  }
  if (!clip.hips) throw new Error('hips の回転チャンネルがありません');
  return clip;
}

const qmul = (a, b) => [
  a[3]*b[0] + a[0]*b[3] + a[1]*b[2] - a[2]*b[1],
  a[3]*b[1] - a[0]*b[2] + a[1]*b[3] + a[2]*b[0],
  a[3]*b[2] + a[0]*b[1] - a[1]*b[0] + a[2]*b[3],
  a[3]*b[3] - a[0]*b[0] - a[1]*b[1] - a[2]*b[2],
];

function sampleTrack(track, t, legacyWaist = false) {
  if (!track) return [0, 0, 0, 1];
  const { times, quats } = track;
  if (t <= times[0]) return quats[0];
  if (t >= times[times.length - 1]) return quats[quats.length - 1];
  let lo = 0, hi = times.length - 1;
  while (hi - lo > 1) { const mid = (lo + hi) >> 1; (times[mid] <= t ? lo = mid : hi = mid); }
  const a = quats[lo], b = quats[hi];
  if (track.interpolation === 'STEP') return a;
  const f = (t - times[lo]) / (times[hi] - times[lo]);
  // glTF LINEARは球面補間。既存の腰追従と微小角では正規化線形補間を使う。
  const cos = dot(a, b);
  if (legacyWaist || cos > 0.9995) return unit(a.map((v, i) => v + (b[i]-v)*f), a);
  const angle = Math.acos(cos);
  const x = Math.sin((1-f)*angle), y = Math.sin(f*angle);
  return unit(a.map((v, i) => v*x + b[i]*y), a);
}

// 左右は本人基準。右手系 [x,y,z,w]。関節差分は基準の局所軸、
// ワールド差分は世界軸で表す。角度表示は右手系 Y-X-Z 順の度数。
export function upperBodyAt(clip, t) {
  const transforms = new Map();
  for (const [i, { parent, rest, worldRest, track }] of clip.hierarchy) {
    const local = track ? sampleTrack(track, t) : rest;
    const world = qmul(transforms.get(parent)?.world ?? identity, local);
    const localDelta = qmul(inverse(rest), local);
    const worldDelta = qmul(world, inverse(worldRest));
    transforms.set(i, { world, localDelta, worldDelta, ...quatToYawPitchRoll(localDelta) });
  }
  // ノード欠損はnull。トラックのみ欠損なら基準回転のまま親に追従する。
  return Object.fromEntries(upperBones.map(name => [name, transforms.get(clip.nodes[name]) ?? null]));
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
  const hipsQ = sampleTrack(clip.hips, t, true);
  const hips = quatToYawPitchRoll(hipsQ);
  const chestQ = qmul(qmul(hipsQ, sampleTrack(clip.spine, t, true)), sampleTrack(clip.chest ?? clip.upperChest, t, true));
  const chest = quatToYawPitchRoll(chestQ);
  return {
    yawDeg: hips.yawDeg,
    pitchDeg: hips.pitchDeg,
    rollDeg: hips.rollDeg,
    chestYawDeg: chest.yawDeg,
    chestPitchDeg: chest.pitchDeg,
  };
}

// 60fps で従来の alpha=.5 に一致。シーク時は履歴を破棄する。
export function vrmaSource(clip, report) {
  let state = null;
  return (time, dt, seek) => {
    const t = time % Math.max(clip.duration, 0.01);
    const waist = rigWaistInput(waistAt(clip, t), seek ? null : state, 1 - 0.5 ** (60 * dt));
    state = waist.state;
    report?.(t, waist);
    return { pose: upperBodyAt(clip, t), waist };
  };
}

export function bindVrmaUI(doc, rig) {
  const fileInput = doc.querySelector('.vrma-file');
  const status = doc.querySelector('.vrma-status');
  const pause = doc.querySelector('.vrma-pause');
  const seconds = doc.querySelector('.vrma-time');
  let selection = 0;
  function stop(msg) {
    selection++;
    rig.setMotion(null);
    pause.textContent = '一時停止';
    status.textContent = msg;
  }
  doc.querySelector('.vrma-stop').onclick = () => stop('VRMA停止');
  pause.onclick = () => {
    rig.pause(!rig.getPlayback().paused);
    pause.textContent = rig.getPlayback().paused ? '再開' : '一時停止';
  };
  doc.querySelector('.vrma-seek').onclick = () => rig.seek(seconds.valueAsNumber);
  fileInput.onchange = async () => {
    const file = fileInput.files[0];
    if (!file) return;
    fileInput.value = '';
    const id = ++selection;
    try {
      const buffer = await file.arrayBuffer();
      if (id !== selection) return;
      const clip = parseVrma(buffer);
      pause.textContent = '一時停止';
      rig.setMotion(vrmaSource(clip, (t, out) => {
        status.textContent =
          `${file.name} ${t.toFixed(2)}s / ${clip.duration.toFixed(2)}s 腰ヨー ${out.rawYawDeg.toFixed(1)}°→${out.viewAngleDeg.toFixed(1)}°`;
      }));
    } catch (e) {
      if (id === selection) stop('VRMA読み込み失敗: ' + e.message);
    }
  };
}

if (typeof document !== 'undefined') bindVrmaUI(document, window.RigCore);
