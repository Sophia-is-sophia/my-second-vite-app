import { clamp, damp, lerp, smoothstep } from '../utils/math.js';

/** 麦克风相关错误，reason 供 UI 显示对应提示 */
export class MicError extends Error {
  constructor(reason, original) {
    super(reason);
    this.reason = reason; // insecure | unsupported | noaudio | denied | nodevice | unavailable | unknown
    this.original = original;
  }
}

const CALIBRATION_MS = 1300;
const ABS_FLOOR_DB = -72; // 噪声基线下限：防止数字静音/被静音的麦克风造成误触发

/**
 * 麦克风吹气识别（Web Audio API，全部在本地处理，不录制、不保存、不上传）
 *
 * 判断吹气不只看音量，而是综合：
 *  1. RMS 能量（相对动态噪声基线的 dB 增量）
 *  2. 频谱特征：
 *     - 谐波性（voicedness）：对 500Hz 以上高通信号做音高范围自相关，
 *       说话（有声段）周期性强，吹气是无周期的湍流噪声
 *     - 频谱峰度：500–4000Hz 内相对局部包络的 dB 起伏，谐波会形成梳状峰
 *  3. 环境噪声基线：启动时校准，之后缓慢自适应（吹气期间冻结）
 *  4. 持续时间：需持续 ≥140ms 才判定开始（拍手等瞬态不会触发）
 *  5. 迟滞阈值：启动阈值高、停止阈值低，并有 280ms 的"挂起"时间，避免抖动
 * 输出 0..1 的连续强度 intensity，以及 blowing 状态。
 */
export class AudioAnalyzer {
  constructor() {
    this.ctx = null;
    this.stream = null;
    this.track = null;
    this.source = null;
    this.analyser = null;
    this.active = false;
    this.suspended = false;
    this.listeners = new Map();

    this.sensitivity = 0.5;
    this.processing = { agc: null, ns: null, ec: null };

    // 缓冲
    this.td = null;
    this.fd = null;
    this.dec = null;
    this.hp = { x1: 0, x2: 0, y1: 0, y2: 0 };

    // 状态
    this.calibrating = false;
    this.calStart = 0;
    this.calSamples = [];
    this.floor = -65;
    this.lastT = 0;
    this.Lsm = 0.5;
    this.candTime = 0;
    this.quietTime = 0;
    this.blowing = false;
    this.intensity = 0;

    /** 对外读取的结果（复用同一对象，避免每帧分配） */
    this.out = { intensity: 0, blowing: false, calibrating: false, level: 0, debug: { db: -100, floor: -65, excess: 0, V: 0, P: 0, L: 0 } };
  }

  on(evt, fn) {
    this.listeners.set(evt, fn);
  }
  emit(evt, data) {
    const fn = this.listeners.get(evt);
    if (fn) fn(data);
  }

  static checkSupport() {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (window.isSecureContext === false) return { ok: false, reason: 'insecure' };
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) return { ok: false, reason: 'unsupported' };
    if (!AC) return { ok: false, reason: 'noaudio' };
    return { ok: true };
  }

  setSensitivity(v) {
    this.sensitivity = clamp(v, 0, 1);
  }

  /** 必须在用户点击事件中调用（iOS Safari 要求在手势内创建/恢复 AudioContext） */
  async start() {
    const sup = AudioAnalyzer.checkSupport();
    if (!sup.ok) throw new MicError(sup.reason);
    await this.stop();

    const AC = window.AudioContext || window.webkitAudioContext;
    // 先在手势内创建并恢复，再去等待权限弹窗
    try {
      this.ctx = new AC({ latencyHint: 'interactive' });
    } catch (e) {
      throw new MicError('noaudio', e);
    }
    const resumePromise = this.ctx.resume ? this.ctx.resume().catch(() => {}) : Promise.resolve();

    let stream;
    try {
      // 尽量关闭自动增益 / 噪声抑制 / 回声消除（用 ideal，不支持时被忽略）
      stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: { ideal: false },
          noiseSuppression: { ideal: false },
          autoGainControl: { ideal: false },
          channelCount: { ideal: 1 },
        },
      });
    } catch (e) {
      if (e && (e.name === 'OverconstrainedError' || e.name === 'TypeError' || e.name === 'ConstraintNotSatisfiedError')) {
        try {
          stream = await navigator.mediaDevices.getUserMedia({ audio: true }); // 回退到普通配置
        } catch (e2) {
          await this._closeCtx();
          throw this._mapError(e2);
        }
      } else {
        await this._closeCtx();
        throw this._mapError(e);
      }
    }
    await resumePromise;
    try {
      if (this.ctx.state === 'suspended') await this.ctx.resume();
    } catch (_) {
      /* 状态由 statechange 处理 */
    }

    this.stream = stream;
    this.track = stream.getAudioTracks()[0] || null;
    if (!this.track) {
      this._stopStream();
      await this._closeCtx();
      throw new MicError('nodevice');
    }
    try {
      const st = this.track.getSettings ? this.track.getSettings() : {};
      this.processing = { agc: st.autoGainControl, ns: st.noiseSuppression, ec: st.echoCancellation };
    } catch (_) {}

    this.track.addEventListener('ended', this._onEnded);
    this.track.addEventListener('mute', this._onMute);
    this.track.addEventListener('unmute', this._onUnmute);
    this.ctx.addEventListener('statechange', this._onCtxState);

    this.source = this.ctx.createMediaStreamSource(stream);
    this.analyser = this.ctx.createAnalyser();
    this.analyser.fftSize = 2048;
    this.analyser.smoothingTimeConstant = 0.3;
    this.analyser.minDecibels = -120;
    this.analyser.maxDecibels = -5;
    this.source.connect(this.analyser); // 不连接到 destination：不会回放声音

    const sr = this.ctx.sampleRate;
    this.td = new Float32Array(this.analyser.fftSize);
    this.fd = new Float32Array(this.analyser.frequencyBinCount);
    this.binHz = sr / this.analyser.fftSize;
    this.decFactor = Math.max(1, Math.round(sr / 12000));
    this.fs = sr / this.decFactor;
    this.dec = new Float32Array(Math.floor(this.analyser.fftSize / this.decFactor));
    // 500Hz 二阶 Butterworth 高通（在抽取后的采样率上）
    const fc = 500;
    const w0 = (2 * Math.PI * fc) / this.fs;
    const cosw = Math.cos(w0);
    const alpha = Math.sin(w0) / Math.SQRT2;
    const a0 = 1 + alpha;
    this.hpc = { b0: (1 + cosw) / 2 / a0, b1: -(1 + cosw) / a0, b2: (1 + cosw) / 2 / a0, a1: (-2 * cosw) / a0, a2: (1 - alpha) / a0 };
    this.lagMin = Math.floor(this.fs / 400);
    this.lagMax = Math.ceil(this.fs / 70);

    this.active = true;
    this.suspended = false;
    this.lastT = performance.now();
    this.recalibrate();
    return { processing: this.processing };
  }

  _mapError(e) {
    const n = (e && e.name) || '';
    if (n === 'NotAllowedError' || n === 'PermissionDeniedError' || n === 'SecurityError') return new MicError('denied', e);
    if (n === 'NotFoundError' || n === 'DevicesNotFoundError') return new MicError('nodevice', e);
    if (n === 'NotReadableError' || n === 'TrackStartError' || n === 'AbortError') return new MicError('unavailable', e);
    return new MicError('unknown', e);
  }

  _onEnded = () => {
    this.active = false;
    this._resetOut();
    this.emit('lost', { reason: 'ended' });
  };
  _onMute = () => {
    this._resetOut();
    this.emit('muted', {});
  };
  _onUnmute = () => {
    this.recalibrate();
    this.emit('unmuted', {});
  };
  _onCtxState = () => {
    if (this.ctx && (this.ctx.state === 'suspended' || this.ctx.state === 'interrupted') && !this.suspended) {
      this._resetOut();
      this.emit('interrupted', {});
    }
  };

  _resetOut() {
    this.blowing = false;
    this.intensity = 0;
    this.candTime = 0;
    this.quietTime = 0;
    this.out.intensity = 0;
    this.out.blowing = false;
  }

  /** 重新做环境噪声校准（请保持安静约 1 秒） */
  recalibrate() {
    this.calibrating = true;
    this.calStart = performance.now();
    this.calSamples.length = 0;
    this._resetOut();
    this.emit('calibrating', {});
  }

  /** 页面切到后台：暂停分析并挂起音频上下文 */
  async suspend() {
    this.suspended = true;
    this._resetOut();
    if (this.ctx && this.ctx.state === 'running') {
      try {
        await this.ctx.suspend();
      } catch (_) {}
    }
  }

  /** 回到前台：检查流是否仍然有效，必要时恢复 */
  async resume() {
    this.suspended = false;
    if (!this.stream || !this.track) return false;
    if (this.track.readyState !== 'live') {
      this.active = false;
      this.emit('lost', { reason: 'ended' });
      return false;
    }
    if (this.ctx && this.ctx.state !== 'running') {
      try {
        await this.ctx.resume();
      } catch (_) {}
    }
    if (this.ctx && this.ctx.state !== 'running') {
      this.emit('interrupted', {});
      return false;
    }
    this.lastT = performance.now();
    this.recalibrate();
    return true;
  }

  isHealthy() {
    return !!(this.active && this.track && this.track.readyState === 'live' && this.ctx && this.ctx.state === 'running');
  }

  _stopStream() {
    if (this.track) {
      this.track.removeEventListener('ended', this._onEnded);
      this.track.removeEventListener('mute', this._onMute);
      this.track.removeEventListener('unmute', this._onUnmute);
    }
    if (this.stream) this.stream.getTracks().forEach((t) => t.stop());
    this.stream = null;
    this.track = null;
  }
  async _closeCtx() {
    if (this.ctx) {
      this.ctx.removeEventListener('statechange', this._onCtxState);
      try {
        await this.ctx.close();
      } catch (_) {}
    }
    this.ctx = null;
  }

  async stop() {
    this.active = false;
    try {
      if (this.source) this.source.disconnect();
    } catch (_) {}
    this._stopStream();
    await this._closeCtx();
    this.source = this.analyser = null;
    this._resetOut();
    this.out.calibrating = false;
  }

  // ---------------- 每帧分析 ----------------

  /** 在 requestAnimationFrame 中调用。返回复用的 out 对象。 */
  update(now) {
    const out = this.out;
    if (!this.active || this.suspended || !this.analyser) {
      out.intensity = 0;
      out.blowing = false;
      return out;
    }
    const dt = clamp((now - this.lastT) / 1000, 0.001, 0.1);
    this.lastT = now;

    const td = this.td;
    const fd = this.fd;
    this.analyser.getFloatTimeDomainData(td);
    this.analyser.getFloatFrequencyData(fd);

    // ---- 1. RMS → dBFS ----
    let sum = 0;
    for (let i = 0; i < td.length; i++) sum += td[i] * td[i];
    const rms = Math.sqrt(sum / td.length);
    const db = 20 * Math.log10(rms + 1e-9);

    // ---- 2. 频谱特征 ----
    const V = this._voicedness(td);
    const P = this._peakiness(fd);
    // 谐波性 / 峰度越高越像说话；V>0.45 开始，0.7 基本确定
    const vTerm = smoothstep(0.4, 0.72, V);
    const pTerm = smoothstep(7.5, 11.5, P);
    const voiced = Math.max(vTerm, 0.75 * pTerm);
    const L = 1 - voiced; // 越接近 1 越像无周期的气流噪声
    this.Lsm = damp(this.Lsm, L, 0.09, dt);

    // ---- 3. 校准 ----
    if (this.calibrating) {
      this.calSamples.push(db);
      if (now - this.calStart >= CALIBRATION_MS && this.calSamples.length > 8) {
        const s = this.calSamples.slice().sort((a, b) => a - b);
        // 取较安静的 70% 求均值，抵抗校准期间的突发噪声
        const n = Math.max(4, Math.floor(s.length * 0.7));
        let m = 0;
        for (let i = 0; i < n; i++) m += s[i];
        this.floor = Math.max(ABS_FLOOR_DB, m / n);
        this.calibrating = false;
        this.emit('calibrated', { floor: this.floor });
      }
      out.calibrating = true;
      out.intensity = 0;
      out.blowing = false;
      this._debug(db, 0, V, P, L);
      return out;
    }
    out.calibrating = false;

    // ---- 4. 阈值（灵敏度）----
    const s = this.sensitivity;
    const startExcess = lerp(18, 7, s); // 启动：高于基线的 dB 数
    const stopExcess = startExcess - 4; // 停止：更低（迟滞）
    const range = lerp(34, 20, s); // 从启动到"满强度"的 dB 跨度
    const minAbs = lerp(-34, -52, s); // 绝对电平下限（dBFS）
    const floorEff = Math.max(this.floor, ABS_FLOOR_DB);
    const excess = db - floorEff;

    const wasBlowing = this.blowing;
    const thrE = wasBlowing ? stopExcess : startExcess;
    const thrAbs = wasBlowing ? minAbs - 3 : minAbs;
    const thrL = wasBlowing ? 0.4 : 0.6;
    const cand = excess > thrE && db > thrAbs && this.Lsm > thrL;

    // ---- 5. 持续时间 + 挂起 ----
    if (cand) {
      this.candTime += dt;
      this.quietTime = 0;
    } else {
      this.quietTime += dt;
      if (!wasBlowing) this.candTime = 0;
    }
    if (!this.blowing && this.candTime >= 0.14) this.blowing = true;
    if (this.blowing && this.quietTime >= 0.28) {
      this.blowing = false;
      this.candTime = 0;
    }

    // ---- 6. 噪声基线自适应：非吹气时才更新，快降慢升 ----
    if (!this.blowing && !cand) {
      if (db < this.floor) this.floor = damp(this.floor, db, 0.4, dt);
      else if (excess < startExcess * 0.7) this.floor = damp(this.floor, db, 12, dt);
      if (this.floor < ABS_FLOOR_DB) this.floor = ABS_FLOOR_DB;
    }

    // ---- 7. 归一化强度 0..1（连续、平滑）----
    const nRaw = clamp((excess - startExcess) / range, 0, 1);
    const target = this.blowing && cand ? 0.1 + 0.9 * Math.pow(nRaw, 0.8) : 0;
    this.intensity = damp(this.intensity, target, target > this.intensity ? 0.07 : 0.18, dt);
    if (this.intensity < 0.004) this.intensity = 0;

    out.intensity = this.blowing ? this.intensity : this.intensity * 0.5; // 停止后很快衰减
    out.blowing = this.blowing;
    this._debug(db, excess, V, P, L);
    return out;
  }

  _debug(db, excess, V, P, L) {
    const d = this.out.debug;
    d.db = db;
    d.floor = this.floor;
    d.excess = excess;
    d.V = V;
    d.P = P;
    d.L = this.Lsm;
    this.out.level = clamp((excess + 5) / 45, 0, 1);
  }

  /** 谐波性：500Hz 高通后，在 70–400Hz 音高范围内的最大归一化自相关 */
  _voicedness(td) {
    const f = this.dec;
    const n = f.length;
    const dec = this.decFactor;
    const c = this.hpc;
    const h = this.hp;
    h.x1 = h.x2 = h.y1 = h.y2 = 0; // 每次分析的是一个重叠窗口，滤波器状态需重置
    let k = 0;
    for (let i = 0; i < n; i++) {
      // 抽取（块平均，简单抗混叠）
      let a = 0;
      for (let j = 0; j < dec; j++) a += td[k++];
      const x = a / dec;
      const y = c.b0 * x + c.b1 * h.x1 + c.b2 * h.x2 - c.a1 * h.y1 - c.a2 * h.y2;
      h.x2 = h.x1;
      h.x1 = x;
      h.y2 = h.y1;
      h.y1 = y;
      f[i] = y;
    }
    const S = 48; // 跳过滤波器起始瞬态
    let e0 = 0;
    for (let i = S; i < n; i++) e0 += f[i] * f[i];
    if (e0 < 1e-12) return 0;
    let best = 0;
    for (let lag = this.lagMin; lag <= this.lagMax && lag < n / 2; lag++) {
      let acc = 0;
      let e1 = 0;
      for (let i = S; i + lag < n; i++) {
        acc += f[i] * f[i + lag];
        e1 += f[i + lag] * f[i + lag];
      }
      const r = acc / Math.sqrt(e0 * e1 + 1e-18);
      if (r > best) best = r;
    }
    return best;
  }

  /** 频谱峰度：500–4000Hz 内，各 bin 的 dB 相对 ±6 bin 局部均值的标准差 */
  _peakiness(fd) {
    const lo = Math.max(8, Math.floor(500 / this.binHz));
    const hi = Math.min(fd.length - 8, Math.floor(4000 / this.binHz));
    if (hi - lo < 16) return 0;
    let sumSq = 0;
    let cnt = 0;
    const W = 6;
    // 滑动窗口求局部均值
    let win = 0;
    for (let i = lo - W; i <= lo + W; i++) win += Math.max(fd[i], -140);
    for (let i = lo; i < hi; i++) {
      const mean = win / (2 * W + 1);
      const d = Math.max(fd[i], -140) - mean;
      sumSq += d * d;
      cnt++;
      win += Math.max(fd[i + W + 1], -140) - Math.max(fd[i - W], -140);
    }
    return Math.sqrt(sumSq / cnt);
  }
}
