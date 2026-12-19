import { TUNING } from '../config.js';
import { angleDiff, clamp, damp, smoothstep } from '../utils/math.js';

export const SeedState = { ATTACHED: 0, FLYING: 1, GONE: 2 };

const LOOSEN_WINDOW = 18; // 即将脱落的前 N 颗种子会先"松动"

/**
 * 粒子系统：只负责种子的状态、释放、飞行与清理，
 * 与音频分析完全解耦（只接收 windSpeed / windN 等数值）。
 * 所有粒子对象在构造时一次性创建并复用，运行期间不产生新对象。
 */
export class ParticleSystem {
  constructor(layout) {
    this.seeds = layout.map((l) => ({
      ...l,
      state: SeedState.ATTACHED,
      vis: 1, // 可见度（重生时 0→1）
      lean: 0, // 脱落前的松动倾斜（迎风时向左偏、轻微颤动）
      x: 0, y: 0, vx: 0, vy: 0,
      ang: l.angle, av: 0,
      cx: l.sx, flutter: 1, beak: 1,
      alpha: l.depthAlpha,
      age: 0,
      layerBack: l.kind === 'back', // 背面种子画在花托后面（飞出花球范围后切到前面，切换不可见）
      // 飞行时的目标缩放：按景深变化（正面的更近、略大；背面的更远、略小），大小错落
      flyScale: l.sx * (0.86 + 0.46 * ((Math.max(-1, Math.min(1, l.z)) + 1) / 2) + 0.08 * Math.abs(Math.sin(l.phase * 3))),
    }));
    this.total = this.seeds.length;
    // 绘制顺序：按深度从后到前，固定不变
    this.drawOrder = this.seeds.map((s) => s.index).sort((a, b) => this.seeds[a].z - this.seeds[b].z);
    // 释放顺序：迎风 + 外围优先，带成片的随机性
    this.releaseOrder = this.seeds.slice().sort((a, b) => a.rank - b.rank).map((s) => s.index);
    this.nextRelease = 0;
    this.attachedCount = this.total;
    this.flyingCount = 0;
    this.goneCount = 0;
    this.regenerating = false;
  }

  get releasedCount() {
    return this.total - this.attachedCount;
  }

  /** 是否已经"完全吹散"：全部脱落且全部飞出画面 */
  get isFullyCleared() {
    return this.attachedCount === 0 && this.flyingCount === 0;
  }

  /** 释放 n 颗种子。每颗只会释放一次；整颗（绒毛伞 + 小种子）作为整体脱离。 */
  release(n, view, windN) {
    let done = 0;
    while (done < n && this.nextRelease < this.total) {
      const s = this.seeds[this.releaseOrder[this.nextRelease++]];
      if (s.state !== SeedState.ATTACHED) continue; // 防御：绝不重复释放
      s.state = SeedState.FLYING;
      // 以松动后的姿态起飞（位置和朝向连续，不跳变）
      const a = s.angle + s.lean;
      s.x = view.offX + view.k * (s.ax + Math.sin(a) * s.L);
      s.y = view.offY + view.k * (s.ay - Math.cos(a) * s.L);
      s.ang = a;
      s.cx = s.sx * s.vis;
      s.beak = 1;
      s.age = 0;
      s.vx = -(0.03 + 0.07 * windN) * view.W * (0.6 + 0.4 * s.resp); // 起步很慢，随后被风逐渐带动
      s.vy = -(3 + 8 * ((s.index * 7) % 5) / 5) * view.k;
      s.av = 0;
      s.lean = 0;
      s.alpha = s.depthAlpha;
      this.attachedCount--;
      this.flyingCount++;
      done++;
    }
    return done;
  }

  /**
   * @param {number} dt 秒
   * @param {object} env { t, W, H, k, ambient, windSpeed, windN, ballLeft }
   */
  update(dt, env) {
    const { t, W, k, ambient, windSpeed, windN } = env;

    // ---- 松动：即将脱落的种子在风里先向背风侧倾斜、轻微颤动 ----
    if (!this.regenerating) {
      const end = Math.min(this.total, this.nextRelease + LOOSEN_WINDOW);
      for (let i = this.nextRelease; i < end; i++) {
        const s = this.seeds[this.releaseOrder[i]];
        if (s.state !== SeedState.ATTACHED) continue;
        const prox = 1 - (i - this.nextRelease) / LOOSEN_WINDOW; // 越靠前越松
        // 只做很小的倾斜 + 颤动：倾角大了会绕花托中心整体打转，看起来像整个球在旋转
        const target = -windN * prox * (0.05 + 0.03 * s.resp) + 0.035 * windN * prox * Math.sin(t * 13 + s.phase);
        s.lean = damp(s.lean, target, 0.18, dt);
      }
      // 窗口之外的种子（包括风停后）让倾斜回到 0
      for (let i = end; i < Math.min(this.total, end + 6); i++) {
        const s = this.seeds[this.releaseOrder[i]];
        if (s.lean !== 0) s.lean = Math.abs(s.lean) < 1e-3 ? 0 : damp(s.lean, 0, 0.3, dt);
      }
    }

    if (this.flyingCount === 0) return;
    const reach = (TUNING.junctionRadius + 130) * k * 1.3; // 种子（含长喙）最大视觉半径（屏幕像素）
    const swayGain = 0.35 + 0.6 * windN;
    const bobGain = 0.5 + 0.9 * windN;
    for (let i = 0; i < this.total; i++) {
      const s = this.seeds[i];
      if (s.state !== SeedState.FLYING) continue;
      s.age += dt;

      // --- 水平：始终向左，带惯性、阵风、个体差异 ---
      const gust = 1 + 0.15 * Math.sin(t * 0.7 + s.phase * 2) + 0.07 * Math.sin(t * 1.9 + s.phase2);
      const targetVx = -(ambient * s.speedMul + windSpeed * s.resp) * gust;
      s.vx = damp(s.vx, targetVx, s.tauX, dt);
      if (s.vx > -4) s.vx = -4; // 主方向保证向左，绝不向右

      // --- 垂直：低幅度正弦浮动 + 随风力增大的"上扬"（群体略微向左上方飘）---
      const lift = (0.03 + 0.13 * windN) * s.upMul * Math.abs(s.vx);
      const H = env.H;
      const targetVy = s.drift * H + s.bobA * H * s.bobW * Math.cos(s.bobW * t + s.phase) * bobGain * 0.55 - lift;
      s.vy = damp(s.vy, targetVy, 0.9, dt);

      s.x += s.vx * dt;
      s.y += s.vy * dt;

      // --- 姿态：风越大，绒毛伞越向前倾（茎朝左上），小种子拖在右下，形成拖曳感；叠加轻微摆动 ---
      const drag = 0.1 + 0.5 * Math.min(1, windN * s.resp);
      const targetAng = -drag + s.swayA * Math.sin(s.swayW * t + s.phase2) * swayGain;
      // 起飞后很快翻成"伞朝上、小种子朝下"的飞行姿态（约半秒），而不是在花球边上慢慢自转
      const want = angleDiff(s.ang, targetAng) * (s.age < 0.9 ? 5 : 1.1);
      s.av = damp(s.av, clamp(want, -3.2, 3.2), s.age < 0.9 ? 0.07 : 0.35, dt);
      s.ang += s.av * dt;

      // --- 形变松弛 + 风中绒毛伞的轻微收放（扑动感）---
      const flutter = 1 + 0.045 * windN * Math.sin(t * 8 + s.phase);
      s.cx = damp(s.cx, s.flyScale, 0.8, dt);
      s.beak = damp(s.beak, Math.min(1, s.natural / s.L), 0.9, dt); // 离开花球后，长喙逐渐缩回素材原本的茎长
      s.flutter = flutter;

      if (s.layerBack && s.x + reach < env.ballLeft) s.layerBack = false;

      // 完全飞出左侧才清理（保留一圈运动边距）
      if (s.x + reach < -20) {
        s.state = SeedState.GONE;
        this.flyingCount--;
        this.goneCount++;
      }
    }
  }

  onResize(oldW, oldH, newW, newH) {
    if (!oldW || !oldH) return;
    const fx = newW / oldW;
    const fy = newH / oldH;
    for (const s of this.seeds) {
      if (s.state === SeedState.FLYING) {
        s.x *= fx;
        s.y *= fy;
      }
    }
  }

  startRegeneration() {
    this.regenerating = true;
    this.nextRelease = 0;
    this.attachedCount = this.total;
    this.flyingCount = 0;
    this.goneCount = 0;
    for (const s of this.seeds) {
      s.state = SeedState.ATTACHED;
      s.vis = 0;
      s.lean = 0;
      s.flutter = 1;
      s.beak = 1;
      s.layerBack = s.kind === 'back';
      s.cx = s.sx;
      s.ang = s.angle;
      s.vx = s.vy = s.av = 0;
      s.alpha = s.depthAlpha;
    }
  }

  updateRegen(elapsed) {
    let allDone = true;
    for (const s of this.seeds) {
      const u = (elapsed - s.regenDelay) / TUNING.regenFade;
      s.vis = smoothstep(0, 1, u);
      if (s.vis < 1) allDone = false;
    }
    return allDone && elapsed >= TUNING.regenSpread + TUNING.regenFade + TUNING.regenTail;
  }

  finishRegeneration() {
    this.regenerating = false;
    for (const s of this.seeds) s.vis = 1;
  }
}
