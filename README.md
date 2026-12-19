# Dandelion Breath · 呼吸蒲公英

对着麦克风吹一口气，把蒲公英吹散；吹得越用力，种子飞得越快；吹得越久，脱落的种子越多。全部吹散后，蒲公英会自动重生，可无限循环。

## 运行

```bash
npm install
npm run dev          # http://localhost:5173 （localhost 下可直接使用麦克风）
npm run dev:https    # 自签名 HTTPS，用手机通过局域网 IP 访问时使用（浏览器会提示证书不受信任，选择继续访问）
npm run build        # 产物在 dist/，需部署在 HTTPS 下
npm run preview
```

> 麦克风 API 只能在 **HTTPS 或 localhost** 下使用。声音仅在本机实时分析，不录制、不保存、不上传。

## 使用与测试

1. 点击「开启麦克风」→ 浏览器弹出权限提示 → 选择允许（授权被拒时会自动切换为按住屏幕吹气）。
2. 保持安静约 1 秒（环境噪声校准），然后把嘴靠近麦克风、对准它缓缓吹气。
3. 右上角齿轮：调节**灵敏度**、**吹气测试条**（显示是否检测到吹气）、重新校准、开关麦克风。
4. 替代交互：按住屏幕 / 鼠标左键 / 空格键 = 吹气，松开即停止（与麦克风共用同一套粒子与状态系统）。
5. 调试：URL 加 `?debug`，控制台可访问 `window.__dandelion`（状态机、粒子、分析器）。

## 结构

```
public/assets/            六张素材（背景、花托、三种种子、参考图）
src/main.js               入口：装配各模块、输入、前后台切换、主循环
src/config.js             素材路径、种子几何数据、全部可调参数（TUNING）
src/audio/AudioAnalyzer   麦克风 + 吹气识别（RMS / 谐波性 / 频谱峰度 / 噪声基线 / 持续时间 / 迟滞）
src/input/ManualBlow      按住屏幕/空格 模拟吹气
src/dandelion/DandelionSystem   固定随机种子生成花球布局（参考图风格）：每颗种子是完整的伞+细长喙，喙在花托中心汇聚；外缘一圈等间距种子撑出圆形轮廓；中心一圈短喙种子盖住花托；背面一层只做淡淡的暖色压暗（无灰蓝）；飞出后长喙逐渐缩回素材原本的茎长；释放顺序：屏幕正面的种子先吹散，背面最后
src/dandelion/ParticleSystem    种子状态、释放、飞行、清理、重生（对象池，无每帧分配）
src/AnimationController   状态机 + 两个独立变量（瞬时强度→风速；累计能量→释放数量）
src/render/Renderer       Canvas 2D 分层渲染：背景 → 背面种子 → 花托 → 正面种子；每颗种子的素材被拆成 伞 / 可拉伸的茎中段 / 小种子 三段，按各自喙长拼接；整株占页高 3/5
src/ui/UIController       授权按钮、引导语、设置面板、提示
```

状态机：`INITIALIZING → MIC_PERMISSION → READY ⇄ BLOWING ⇄ COASTING → EMPTY(≈2s) → REGENERATING → READY`。
`COASTING` 不会直接触发重生；只有「全部脱落 + 全部飞出画面左侧」才进入 `EMPTY`。

## 调参

`src/config.js` 的 `TUNING`：种子数量、释放速率（`seedsPerEnergy`、`maxReleasePerSec`）、风速（`ambientSpeed`、`windSpeed`）、空花托停留（`emptyHold`）、重生节奏等。
吹气检测的阈值在 `AudioAnalyzer.update()` 内，随灵敏度滑块连续变化。
