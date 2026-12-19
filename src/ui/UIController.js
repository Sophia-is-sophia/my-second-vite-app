const MESSAGES = {
  denied: '麦克风权限被拒绝了。没关系，可以改用按住屏幕来吹气。',
  nodevice: '没有找到可用的麦克风。可以改用按住屏幕来吹气。',
  unavailable: '麦克风暂时无法使用（可能正被其他应用占用）。可以先按住屏幕吹气。',
  insecure: '麦克风只能在 HTTPS 或 localhost 下使用，现在改为按住屏幕吹气。',
  unsupported: '当前浏览器不支持麦克风输入，已切换为按住屏幕吹气。',
  noaudio: '当前浏览器不支持所需的音频处理功能，已切换为按住屏幕吹气。',
  unknown: '麦克风没能启动，已切换为按住屏幕吹气。',
  lost: '麦克风似乎断开了。可以重新连接，或先按住屏幕吹气。',
  interrupted: '麦克风被系统暂停了，点一下恢复。',
};

/**
 * UI 控制器：麦克风授权、引导语、设置面板、提示信息。
 * 只负责 DOM，不包含任何粒子或音频逻辑，通过回调与外部通信。
 */
export class UIController {
  constructor(handlers) {
    this.h = handlers;
    const $ = (id) => document.getElementById(id);
    this.stage = $('stage');
    this.hint = $('hint');
    this.subhint = $('subhint');
    this.notice = $('notice');
    this.micBtn = $('mic-btn');
    this.manualBtn = $('manual-btn');
    this.retryBtn = $('retry-btn');
    this.privacy = $('privacy');
    this.gear = $('settings-btn');
    this.panel = $('settings');
    this.sens = $('sens');
    this.meter = document.querySelector('.meter');
    this.meterFill = $('meter-fill');
    this.meterText = $('meter-text');
    this.recalBtn = $('recal-btn');
    this.micToggle = $('mic-toggle');
    this.mode = 'none'; // none | mic | manual
    this.panelOpen = false;
    this.retryAction = null;

    this.micBtn.addEventListener('click', () => this.h.onRequestMic());
    this.manualBtn.addEventListener('click', () => this.h.onUseManual());
    this.retryBtn.addEventListener('click', () => this.retryAction && this.retryAction());
    this.gear.addEventListener('click', () => this.togglePanel());
    this.recalBtn.addEventListener('click', () => this.h.onRecalibrate());
    this.micToggle.addEventListener('click', () => this.h.onToggleMic());
    this.sens.addEventListener('input', () => this.h.onSensitivity(Number(this.sens.value) / 100));
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && this.panelOpen) this.togglePanel(false);
    });
  }

  setSensitivity(v) {
    this.sens.value = String(Math.round(v * 100));
  }

  /** 资源加载完成：显示授权引导 */
  showPermissionPrompt() {
    this.stage.dataset.ui = 'permission';
    this.hint.textContent = '对着麦克风，轻轻吹一口气吧。';
    this.subhint.textContent = '';
    this.micBtn.disabled = false;
    this.micBtn.textContent = '开启麦克风';
    this.updateToggle();
  }

  setBusy(text) {
    this.micBtn.disabled = true;
    this.micBtn.textContent = text;
  }
  clearBusy() {
    this.micBtn.disabled = false;
    this.micBtn.textContent = '开启麦克风';
  }

  setMode(mode) {
    this.mode = mode;
    this.updateToggle();
  }

  updateToggle() {
    this.micToggle.textContent = this.mode === 'mic' ? '关闭麦克风' : '开启麦克风';
  }

  /** 进入等待吹气状态后的引导文案 */
  showReadyHint() {
    this.stage.dataset.ui = 'ready';
    this.hint.textContent = this.mode === 'manual' ? '按住屏幕，轻轻吹一口气吧。' : '对着麦克风，轻轻吹一口气吧。';
    this.subhint.textContent = this.mode === 'manual' ? '松开即停止 · 也可以按住空格键' : '';
  }

  /** 吹气开始 / 飘散中：隐藏引导，让蒲公英成为视觉中心 */
  hideGuide() {
    this.stage.dataset.ui = 'playing';
    if (this.notice.textContent && !this.noticeSticky) this.clearMessage();
  }

  setCalibrating(on) {
    if (this.stage.dataset.ui === 'loading') return;
    if (on) this.subhint.textContent = '正在安静地聆听周围…';
    else if (this.mode === 'mic') this.subhint.textContent = '';
  }

  showMessage(reason, { retry, sticky = false } = {}) {
    this.noticeSticky = sticky; // 非 sticky 的提示在开始吹气后自动消失，不遮挡种子的飘散路径
    this.notice.textContent = MESSAGES[reason] || reason || '';
    this.stage.dataset.notice = '1'; // 吹气过程中出现故障时，仍能看到提示
    if (retry) {
      this.retryAction = retry.fn;
      this.retryBtn.textContent = retry.label;
      this.retryBtn.hidden = false;
    } else {
      this.retryBtn.hidden = true;
      this.retryAction = null;
    }
  }
  clearMessage() {
    delete this.stage.dataset.notice;
    this.notice.textContent = '';
    this.retryBtn.hidden = true;
    this.retryAction = null;
  }

  /** 授权成功后隐藏授权按钮（保留引导语） */
  hideAuthUI() {
    this.stage.dataset.ui = 'ready';
  }

  loaded() {
    this.stage.dataset.ui = 'permission';
  }

  fatal(text) {
    const el = document.getElementById('loading');
    el.textContent = text;
    this.stage.dataset.ui = 'loading';
    el.style.opacity = 1;
    el.style.pointerEvents = 'auto';
  }

  togglePanel(force) {
    this.panelOpen = force === undefined ? !this.panelOpen : force;
    this.panel.hidden = !this.panelOpen;
    this.gear.setAttribute('aria-expanded', String(this.panelOpen));
  }

  /** 设置面板里的"吹气测试"：仅面板打开时刷新 */
  updateMeter(out, hasMic) {
    if (!this.panelOpen) return;
    if (!hasMic) {
      this.meterFill.style.width = '0%';
      this.meter.classList.remove('on');
      this.meterText.textContent = '麦克风未开启（可按住屏幕或空格键吹气）';
      return;
    }
    if (out.calibrating) {
      this.meterFill.style.width = '0%';
      this.meterText.textContent = '正在校准环境噪声，请先保持安静…';
      return;
    }
    const lvl = out.blowing ? Math.max(0.12, out.intensity) : Math.min(out.level * 0.5, 0.45);
    this.meterFill.style.width = `${Math.round(lvl * 100)}%`;
    this.meter.classList.toggle('on', out.blowing);
    this.meterText.textContent = out.blowing ? '检测到吹气 ✓' : '正在聆听…对着麦克风吹一口气试试';
  }
}
