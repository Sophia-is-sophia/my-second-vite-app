import { BASE_GEOM, SEED_DEFS, TUNING } from '../config.js';
import { lerp, mulberry32 } from '../utils/math.js';

/** 各变体的茎长（素材原始像素）：附着点 → 茎顶 */
export const STALK_NATIVE = SEED_DEFS.map((d) => Math.hypot(d.junction.x - d.attach.x, d.junction.y - d.attach.y));

/**
 * 种子渲染类别（决定色调与清晰度，用来叠出景深与体积）
 *  front：正面清晰的种子；lit：左上受光面（偏暖）；shade：右下背光面（偏冷）
 *  back ：球体背面的种子，偏冷、偏柔，像参考图里透出来的灰蓝色衬底
 */
export const KIND = { FRONT: 'front', LIT: 'lit', SHADE: 'shade', BACK: 'back' };
const ALPHA = { front: 0.97, lit: 0.97, shade: 0.97, back: 0.85 };

/**
 * 生成花球的初始布局（花托素材坐标系，固定随机种子 → 每轮形状一致）
 *
 * 参照 dandelion_reference.png：每颗种子的绒毛伞中心（茎顶）落在球面上，
 * 一根细长的"喙"从花托中心向外放射到绒毛伞，绒毛伞朝外展开。
 * 球面上用"最佳候选"采样（均匀但不机械），正交投影到 2D；
 * 投影过于靠近中心的点被剔除——参考图中心只有汇聚的喙，没有绒毛伞。
 * 深度 z>0 为正面（用户看得到的一面），z<0 为背面。
 *
 * 释放顺序：正面种子优先（用户眼睛能看到被吹散），带迎风偏置与成片的随机；
 * 背面种子在正面被吹开、露出来之后才脱落。
 */
export function generateLayout(count) {
  const rng = mulberry32(TUNING.layoutSeed);
  const s0 = TUNING.seedScale;
  const { disc, ball } = BASE_GEOM;
  const Rj = TUNING.junctionRadius;
  const MIN_RHO = 0.2; // 投影到中心的最小半径（相对 Rj）
  const CORE = 10; // 围绕花托中心的一圈短喙种子：盖住花托，中心只见汇聚的喙
  const RIM = 26; // 花球外缘一圈等间距的种子：撑出规整的圆形轮廓

  const randomDir = (front) => {
    for (;;) {
      const z = front ? rng() : -1 + rng() * 0.9;
      const phi = rng() * Math.PI * 2;
      const r = Math.sqrt(1 - z * z);
      const d = { x: r * Math.cos(phi), y: r * Math.sin(phi), z };
      if (d.y > TUNING.bottomExclude) continue; // 下方留给萼片和花茎
      if (r < MIN_RHO) continue;
      return d;
    }
  };

  // ---- 球面采样：外缘环 + 最佳候选（均匀但不机械） ----
  const nBack = Math.round(count * 0.24);
  const nFront = Math.max(0, count - nBack - CORE - RIM);
  const sample = (n, front) => {
    const pts = [];
    if (front) {
      for (let i = 0; i < RIM; i++) {
        const ph = (Math.PI * 2 * i) / RIM;
        const zz = 0.1;
        const r = Math.sqrt(1 - zz * zz);
        const d = { x: r * Math.cos(ph), y: r * Math.sin(ph), z: zz };
        if (d.y > TUNING.bottomExclude) continue;
        const rf = lerp(0.97, 1.0, rng());
        pts.push({ x: d.x * rf, y: d.y * rf, z: d.z * rf, dir: d, rf });
      }
    }
    const start = pts.length;
    for (let i = 0; i < n; i++) {
      let best = null;
      let bestScore = -1;
      for (let c = 0; c < 18; c++) {
        const d = randomDir(front);
        const rf = lerp(0.9, 1.0, rng());
        const cand = { x: d.x * rf, y: d.y * rf, z: d.z * rf, dir: d, rf };
        let minD = Infinity;
        for (let j = 0; j < pts.length; j++) {
          const dx = cand.x - pts[j].x;
          const dy = cand.y - pts[j].y;
          const dz = cand.z - pts[j].z;
          const dd = dx * dx + dy * dy + dz * dz;
          if (dd < minD) minD = dd;
        }
        if (minD > bestScore) {
          bestScore = minD;
          best = cand;
        }
      }
      pts.push(best);
    }
    return pts;
  };
  const backPts = sample(nBack, false);
  const frontPts = sample(nFront, true);
  const pts = [];
  for (let i = 0; i < CORE; i++) pts.push({ core: i });
  for (const p of backPts) pts.push(p);
  for (const p of frontPts) pts.push(p);

  const f = [rng() * 6.28, rng() * 6.28, rng() * 6.28]; // 空间相干的松动场（片状缺口）

  const seeds = [];
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i];
    const core = p.core !== undefined;
    const dir = core ? { x: 0, y: 0, z: 0.95 } : p.dir;
    const variant = Math.floor(rng() * 3);
    const natural = STALK_NATIVE[variant] * s0; // 素材自带茎长（花托坐标系）
    const sx = core ? 1 : lerp(0.92, 1.08, rng());

    let ax, ay, px, py, len, angle;
    if (core) {
      angle = (p.core / CORE) * Math.PI * 2 + (rng() - 0.5) * 0.3;
      len = 64 + (rng() - 0.5) * 16;
      ax = disc.x;
      ay = disc.y - 4;
    } else {
      // 附着点集中在花托中心的小范围内 → 喙在中心汇聚
      ax = disc.x + dir.x * 20 + (rng() - 0.5) * 8;
      ay = disc.y - 6 + dir.y * 6 + (rng() - 0.5) * 5;
      px = ball.x + p.x * Rj;
      py = ball.y + p.y * Rj;
      const dx = px - ax;
      const dy = py - ay;
      const d0 = Math.hypot(dx, dy) || 1;
      len = Math.max(d0, natural);
      angle = Math.atan2(dx / d0, -dy / d0) + (rng() - 0.5) * 0.28;
    }
    px = ax + Math.sin(angle) * len;
    py = ay - Math.cos(angle) * len;

    const kind = !core && dir.z < 0 ? KIND.BACK : KIND.FRONT;

    // 释放顺序键：正面优先（+3 的台阶保证背面一定排在所有正面之后）
    const r2d = Math.hypot(px - ball.x, py - ball.y) / Rj;
    const windward = (px - ball.x) / Rj;
    const field = 0.5 * Math.sin(px * 0.021 + f[0]) * Math.cos(py * 0.017 + f[1]) + 0.5 * Math.sin((px + py) * 0.013 + f[2]);
    const releaseKey = core
      ? 3.25 + 0.75 * Math.sin(angle) + 0.9 * rng() // 中心圈混入正面序列：迎风侧先松动，吹到一半时这一圈已被吹得残缺
      : (dir.z >= 0 ? 3 : 0) + 0.7 * Math.max(dir.z, 0) + 0.55 * windward + 0.5 * field + 0.42 * rng() + 0.2 * r2d;

    seeds.push({
      index: i,
      variant,
      kind,
      ax, ay,
      px, py,
      natural,
      L: len, // 绒毛伞中心到附着点的距离（花托坐标系）；飞行中保持不变（喙的长度是种子自身的）
      angle,
      sx,
      z: core ? 0.95 : dir.z + rng() * 0.05,
      depthAlpha: ALPHA[kind] * lerp(0.94, 1.04, rng()),
      releaseKey,
      resp: lerp(0.78, 1.25, rng()),
      speedMul: lerp(0.8, 1.2, rng()),
      tauX: lerp(0.55, 1.15, rng()),
      drift: lerp(-0.026, 0.034, rng()), // 页面高度/秒
      upMul: lerp(0.3, 1.5, rng()),
      bobA: lerp(0.012, 0.03, rng()),
      bobW: lerp(0.9, 2.1, rng()),
      swayA: lerp(0.08, 0.24, rng()),
      swayW: lerp(0.7, 1.5, rng()),
      phase: rng() * Math.PI * 2,
      phase2: rng() * Math.PI * 2,
    });
  }

  const byKey = seeds.slice().sort((a, b) => b.releaseKey - a.releaseKey);
  byKey.forEach((s, rank) => {
    s.rank = rank;
    // 重生：背面先出现、正面后出现（与脱落顺序相反），球体由内向外长回来
    s.regenDelay = (1 - rank / (seeds.length - 1)) * TUNING.regenSpread + rng() * 0.12;
  });
  return seeds;
}
