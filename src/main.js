import { loadAssets } from './utils/assets.js';
import { TUNING } from './config.js';
import { generateLayout } from './dandelion/DandelionSystem.js';
import { ParticleSystem } from './dandelion/ParticleSystem.js';
import { Renderer } from './render/Renderer.js';
import { AudioAnalyzer, MicError } from './audio/AudioAnalyzer.js';
import { ManualBlow } from './input/ManualBlow.js';
import { AnimationController, AppState } from './AnimationController.js';
import { UIController } from './ui/UIController.js';

const SENS_KEY = 'dandelion-breath:sensitivity';

function readSensitivity() {
  try {
    const v = parseFloat(localStorage.getItem(SENS_KEY));
    if (!Number.isNaN(v)) return Math.min(1, Math.max(0, v));
  } catch (_) {}
  return 0.5;
}
function saveSensitivity(v) {
  try {
    localStorage.setItem(SENS_KEY, String(v));
  } catch (_) {}
}

async function main() {
  const analyzer = new AudioAnalyzer();
  const manual = new ManualBlow();
  let ctrl = null;
  let renderer = null;
  let ps = null;
  let micMode = false; // 麦克风分析是否启用

  // ---------------- UI ----------------
  const ui = new UIController({
    onRequestMic: () => requestMic(),
    onUseManual: () => useManual(),
    onSensitivity: (v) => {
      analyzer.setSensitivity(v);
      saveSensitivity(v);
    },
    onRecalibrate: () => analyzer.active && analyzer.recalibrate(),
    onToggleMic: async () => {
      if (micMode) {
        await analyzer.stop();
        micMode = false;
        ui.setMode('manual');
        ui.clearMessage();
      } else {
        requestMic();
      }
    },
  });
  const sens = readSensitivity();
  analyzer.setSensitivity(sens);
  ui.setSensitivity(sens);

  // ---------------- 素材 ----------------
  let images;
  try {
    images = await loadAssets();
  } catch (e) {
    console.error(e);
    ui.fatal(e.message || '素材加载失败');
    return;
  }

  renderer = new Renderer(document.getElementById('scene'), images);
  renderer.resize();
  const small = Math.min(renderer.view.W, renderer.view.H) < 520 || (navigator.hardwareConcurrency || 8) <= 4;
  ps = new ParticleSystem(generateLayout(small ? TUNING.seedCountSmall : TUNING.seedCount));

  ctrl = new AnimationController({
    particles: ps,
    renderer,
    getInput: (dt, t) => {
      const m = manual.update(dt, t);
      let blowing = m.blowing;
      let intensity = m.intensity;
      if (micMode && analyzer.active) {
        const a = analyzer.update(performance.now());
        if (a.blowing) blowing = true;
        if (a.intensity > intensity) intensity = a.intensity;
      }
      return { blowing, intensity };
    },
    onState: (state) => {
      if (state === AppState.READY) ui.showReadyHint();
      else if (state === AppState.MIC_PERMISSION) ui.showPermissionPrompt();
      else if (state === AppState.BLOWING || state === AppState.COASTING || state === AppState.EMPTY || state === AppState.REGENERATING) ui.hideGuide();
    },
  });

  // ---------------- 麦克风 ----------------
  analyzer.on('calibrating', () => ui.setCalibrating(true));
  analyzer.on('calibrated', () => ui.setCalibrating(false));
  analyzer.on('lost', () => {
    micMode = false;
    ui.setMode('manual');
    manual.enabled = true;
    ui.setCalibrating(false);
    ui.showMessage('lost', { sticky: true, retry: { label: '重新连接麦克风', fn: () => requestMic() } });
  });
  analyzer.on('interrupted', () => {
    ui.showMessage('interrupted', {
      sticky: true,
      retry: {
        label: '恢复麦克风',
        fn: async () => {
          const ok = await analyzer.resume();
          if (ok) ui.clearMessage();
          else requestMic();
        },
      },
    });
  });
  analyzer.on('muted', () => ui.showMessage('麦克风已被系统静音，取消静音后会自动继续。'));
  analyzer.on('unmuted', () => ui.clearMessage());

  async function requestMic() {
    ui.setBusy('请求麦克风…');
    ui.clearMessage();
    try {
      await analyzer.start(); // 必须由用户点击直接触发
      micMode = true;
      manual.enabled = true; // 同时保留"按住屏幕"作为备用
      ui.clearBusy();
      ui.setMode('mic');
      ui.hideAuthUI();
      ctrl.enterReady();
      if (ctrl.state === AppState.READY) ui.showReadyHint();
    } catch (e) {
      ui.clearBusy();
      const reason = e instanceof MicError ? e.reason : 'unknown';
      if (!(e instanceof MicError)) console.error(e);
      // 回退：按住屏幕模拟吹气，使用同一套粒子与状态系统
      micMode = false;
      manual.enabled = true;
      ui.setMode('manual');
      const retry = reason === 'unavailable' ? { label: '再试一次', fn: () => requestMic() } : null;
      ctrl.enterReady();
      ui.showReadyHint();
      ui.showMessage(reason, { retry });
    }
  }

  function useManual() {
    manual.enabled = true;
    micMode = false;
    ui.setMode('manual');
    ui.clearMessage();
    ctrl.enterReady();
    ui.showReadyHint();
  }

  // ---------------- 替代交互：按住屏幕 / 鼠标 / 空格 ----------------
  const stage = document.getElementById('stage');
  stage.addEventListener('pointerdown', (e) => {
    if (e.target.closest('.ui-interactive')) return;
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    manual.press(`p${e.pointerId}`);
  });
  const up = (e) => manual.release(`p${e.pointerId}`);
  window.addEventListener('pointerup', up);
  window.addEventListener('pointercancel', up);
  window.addEventListener('blur', () => manual.releaseAll());
  window.addEventListener('keydown', (e) => {
    if (e.code !== 'Space' || e.repeat) return;
    const tag = e.target && e.target.tagName;
    if (tag === 'BUTTON' || tag === 'INPUT') return;
    e.preventDefault();
    manual.press('space');
  });
  window.addEventListener('keyup', (e) => {
    if (e.code === 'Space') manual.release('space');
  });
  stage.addEventListener('contextmenu', (e) => e.preventDefault());

  // ---------------- 尺寸变化 ----------------
  const onResize = () => {
    const { W: ow, H: oh } = renderer.view;
    if (renderer.resize()) ps.onResize(ow, oh, renderer.view.W, renderer.view.H);
  };
  window.addEventListener('resize', onResize);
  window.addEventListener('orientationchange', () => setTimeout(onResize, 200));
  if (window.ResizeObserver) new ResizeObserver(onResize).observe(stage);

  // ---------------- 主循环 ----------------
  let raf = 0;
  let last = performance.now();
  let t = 0;
  let slowTime = 0;
  let ema = 16;
  function frame(ts) {
    raf = requestAnimationFrame(frame);
    const rawDt = (ts - last) / 1000;
    last = ts;
    const dt = Math.min(Math.max(rawDt, 0), 0.05); // 用真实时间差；极端卡顿时截断，避免粒子瞬移
    t += dt;
    ctrl.update(dt, t);
    renderer.render(ps);
    ui.updateMeter(analyzer.out, micMode && analyzer.active);

    // 简易性能调节：持续掉帧时降低渲染分辨率
    ema += (rawDt * 1000 - ema) * 0.05;
    if (ema > 30 && renderer.maxDpr > 1) {
      slowTime += rawDt;
      if (slowTime > 2.5) {
        slowTime = 0;
        ema = 16;
        renderer.setMaxDpr(renderer.maxDpr > 1.5 ? 1.5 : 1);
        onResize();
      }
    } else slowTime = 0;
  }

  // ---------------- 页面前后台切换 ----------------
  document.addEventListener('visibilitychange', async () => {
    if (document.hidden) {
      cancelAnimationFrame(raf);
      raf = 0;
      manual.releaseAll();
      if (micMode) analyzer.suspend();
    } else {
      last = performance.now();
      if (!raf) raf = requestAnimationFrame(frame);
      if (micMode && analyzer.stream) await analyzer.resume(); // 检查麦克风流是否仍有效
    }
  });
  window.addEventListener('pagehide', () => analyzer.stop());
  window.addEventListener('error', (e) => console.error('[error]', e.message));

  // ---------------- 启动 ----------------
  ui.loaded();
  ctrl.enterPermission(); // INITIALIZING → MIC_PERMISSION（不会自动申请麦克风权限）
  raf = requestAnimationFrame(frame);

  if (location.search.includes('debug')) {
    window.__dandelion = { ctrl, ps, renderer, analyzer, manual, ui, TUNING, setMic: (v) => (micMode = v) };
  }
}

main().catch((e) => {
  console.error(e);
  const el = document.getElementById('loading');
  if (el) el.textContent = '出了点问题，请刷新页面重试。';
});
