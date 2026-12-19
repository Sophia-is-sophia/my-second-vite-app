import { TUNING } from './config.js';
import { clamp, damp } from './utils/math.js';

export const AppState = {
  INITIALIZING: 'INITIALIZING',
  MIC_PERMISSION: 'MIC_PERMISSION',
  READY: 'READY',
  BLOWING: 'BLOWING',
  COASTING: 'COASTING',
  EMPTY: 'EMPTY',
  REGENERATING: 'REGENERATING',
};

/**
 * 动画控制器：状态机 + 两个独立的控制变量
 *   变量 A：瞬时吹气强度 → 平滑成 windN → 决定"已脱落种子"的飞行速度
 *   变量 B：累计有效吹气能量 energy → 决定"已释放的种子数量"
 *
 * 状态流转：
 *   INITIALIZING → MIC_PERMISSION → READY ⇄ BLOWING ⇄ COASTING
 *   （全部脱落且全部飞出画面）→ EMPTY（停留 ~2s）→ REGENERATING → READY
 * COASTING 永远不会直接进入 REGENERATING。
 */
export class AnimationController {
  /**
   * @param {object} deps { particles, renderer, getInput(dt,t) → {intensity, blowing}, onState(state, prev) }
   */
  constructor({ particles, renderer, getInput, onState }) {
    this.ps = particles;
    this.renderer = renderer;
    this.getInput = getInput;
    this.onState = onState || (() => {});

    this.state = AppState.INITIALIZING;
    this.energy = 0; // 变量 B：累计有效吹气能量 = Σ(有效强度 × dt)
    this.windN = 0; // 变量 A（平滑后）
    this.windSpeed = 0; // 像素/秒
    this.t = 0;
    this.stateTime = 0;
    this.armed = true; // 重生后需要先停止吹气才能再次触发
    this.env = { t: 0, W: 0, H: 0, k: 1, ambient: 0, windSpeed: 0, windN: 0, ballLeft: 0 };
    this.stats = { releasedThisRound: 0, rounds: 0 };
  }

  setState(next) {
    if (next === this.state) return;
    const prev = this.state;
    this.state = next;
    this.stateTime = 0;
    this.onState(next, prev);
  }

  /** 授权完成（或选择替代交互）后进入等待吹气 */
  enterReady() {
    if (this.state === AppState.INITIALIZING || this.state === AppState.MIC_PERMISSION) this.setState(AppState.READY);
  }
  enterPermission() {
    if (this.state === AppState.INITIALIZING) this.setState(AppState.MIC_PERMISSION);
  }

  update(dt, t) {
    this.t = t;
    this.stateTime += dt;
    const v = this.renderer.view;
    const input = this.getInput(dt, t);
    const st = this.state;

    const controllable = st === AppState.READY || st === AppState.BLOWING || st === AppState.COASTING;
    let blowing = controllable && input.blowing;
    let intensity = blowing ? clamp(input.intensity, 0, 1) : 0;

    // 重生完成后，如果用户仍在吹气，需要先停一下再触发（避免立刻误释放）
    if (!this.armed) {
      if (!input.blowing) this.armed = true;
      blowing = false;
      intensity = 0;
    }

    // ---- 变量 A：瞬时强度 → 平滑风速（攻击快、释放慢 = 惯性）----
    const tau = intensity > this.windN ? TUNING.windAttack : TUNING.windRelease;
    this.windN = damp(this.windN, intensity, tau, dt);
    if (this.windN < 0.002) this.windN = 0;
    const W = v.W;
    this.windSpeed = W * TUNING.windSpeed * Math.pow(this.windN, 1.15);

    // ---- 变量 B：累计能量 → 释放种子 ----
    if (controllable) {
      if (blowing) {
        this.energy += Math.pow(intensity, TUNING.releasePower) * dt;
        const target = this._targetReleased();
        const need = target - this.ps.releasedCount;
        if (need > 0) {
          const cap = Math.max(1, Math.ceil(TUNING.maxReleasePerSec * dt));
          this.ps.release(Math.min(need, cap), v, this.windN);
        }
      } else {
        // 停止吹气 = 暂停释放：丢弃尚未兑现的整数部分，只保留小数进度
        const frac = this.energy * TUNING.seedsPerEnergy - this.ps.releasedCount;
        if (frac > 0.999) this.energy = (this.ps.releasedCount + 0.999) / TUNING.seedsPerEnergy;
      }
    }

    // ---- 粒子运动（任何状态下都在继续：停止吹气 ≠ 暂停画面）----
    const env = this.env;
    env.t = t;
    env.W = W;
    env.H = v.H;
    env.k = v.k;
    env.ambient = W * TUNING.ambientSpeed;
    env.windSpeed = this.windSpeed;
    env.windN = this.windN;
    env.ballLeft = v.ballLeft;
    this.ps.update(dt, env);

    // ---- 状态机 ----
    switch (st) {
      case AppState.READY:
      case AppState.BLOWING:
      case AppState.COASTING: {
        if (this.ps.isFullyCleared) {
          this.setState(AppState.EMPTY);
        } else if (blowing) {
          this.setState(AppState.BLOWING);
        } else if (this.ps.releasedCount > 0 || this.ps.flyingCount > 0) {
          this.setState(AppState.COASTING);
        } else {
          this.setState(AppState.READY);
        }
        break;
      }
      case AppState.EMPTY:
        if (this.stateTime >= TUNING.emptyHold) {
          this.ps.startRegeneration();
          this.setState(AppState.REGENERATING);
        }
        break;
      case AppState.REGENERATING:
        if (this.ps.updateRegen(this.stateTime)) {
          this.ps.finishRegeneration();
          this.energy = 0;
          this.windN = 0;
          this.armed = !input.blowing;
          this.stats.rounds++;
          this.setState(AppState.READY);
        }
        break;
      default:
        break;
    }
  }

  /** 累计能量对应的应释放数量（带浮点保护，保证最终必定能释放完） */
  _targetReleased() {
    const total = this.ps.total;
    const raw = this.energy * TUNING.seedsPerEnergy;
    if (raw >= total - 1e-3) return total;
    return Math.min(total, Math.floor(raw + 1e-6));
  }
}
