import { clamp, damp } from '../utils/math.js';

/**
 * 替代交互：按住屏幕 / 鼠标左键 / 空格键 模拟吹气，松开即停止。
 * 按住越久，模拟的"吹气强度"越大（0.3 → 0.85），带一点自然的起伏。
 * 输出格式与 AudioAnalyzer 完全一致，所以走同一套粒子与状态系统。
 */
export class ManualBlow {
  constructor() {
    this.holds = new Set();
    this.heldTime = 0;
    this.intensity = 0;
    this.out = { intensity: 0, blowing: false };
    this.enabled = false;
  }
  press(id) {
    if (!this.enabled) return;
    this.holds.add(id);
  }
  release(id) {
    this.holds.delete(id);
  }
  releaseAll() {
    this.holds.clear();
  }
  get pressed() {
    return this.holds.size > 0;
  }
  update(dt, t) {
    const out = this.out;
    if (this.enabled && this.pressed) {
      this.heldTime += dt;
      const ramp = clamp(this.heldTime / 2.2, 0, 1);
      const target = 0.3 + 0.55 * ramp + 0.04 * Math.sin(t * 5.3) * ramp;
      this.intensity = damp(this.intensity, target, 0.12, dt);
      out.blowing = true;
    } else {
      this.heldTime = 0;
      this.intensity = damp(this.intensity, 0, 0.1, dt);
      if (this.intensity < 0.01) this.intensity = 0;
      out.blowing = false;
    }
    out.intensity = this.intensity;
    return out;
  }
}
