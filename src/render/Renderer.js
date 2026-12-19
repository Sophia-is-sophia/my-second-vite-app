import { BASE_GEOM, SEED_DEFS, TUNING } from '../config.js';
import { SeedState } from '../dandelion/ParticleSystem.js';
import { STALK_NATIVE } from '../dandelion/DandelionSystem.js';

/** 分步缩小（每次不超过 2×），避免一次性大幅缩小产生锯齿 */
function resizeHQ(src, sx, sy, sw, sh, dw, dh) {
  let cur = document.createElement('canvas');
  cur.width = sw;
  cur.height = sh;
  let c = cur.getContext('2d');
  c.drawImage(src, sx, sy, sw, sh, 0, 0, sw, sh);
  let cw = sw;
  let ch = sh;
  while (cw / 2 >= dw && ch / 2 >= dh) {
    const nw = Math.max(1, Math.floor(cw / 2));
    const nh = Math.max(1, Math.floor(ch / 2));
    const next = document.createElement('canvas');
    next.width = nw;
    next.height = nh;
    const nc = next.getContext('2d');
    nc.imageSmoothingEnabled = true;
    nc.imageSmoothingQuality = 'high';
    nc.drawImage(cur, 0, 0, cw, ch, 0, 0, nw, nh);
    cur = next;
    cw = nw;
    ch = nh;
  }
  const out = document.createElement('canvas');
  out.width = Math.max(1, Math.round(dw));
  out.height = Math.max(1, Math.round(dh));
  const oc = out.getContext('2d');
  oc.imageSmoothingEnabled = true;
  oc.imageSmoothingQuality = 'high';
  oc.drawImage(cur, 0, 0, cw, ch, 0, 0, out.width, out.height);
  return out;
}

/**
 * 渲染器：背景 → 背面种子 → 空花托+花茎 → 前面种子。
 * 背景与花托预渲染到离屏画布（仅在尺寸变化时重建），每帧只做少量 drawImage。
 */
export class Renderer {
  constructor(canvas, images, opts = {}) {
    this.canvas = canvas;
    this.opts = opts; // 导出用：{ transparent, noStemFade, cxRatio, bottomRatio }
    this.ctx = canvas.getContext('2d', { alpha: !!opts.transparent });
    this.images = images; // { background, base, seeds:[img,img,img] }
    this.maxDpr = 2;
    this.view = { W: 0, H: 0, dpr: 1, k: 1, offX: 0, offY: 0, ballLeft: 0 };
    this.bgCache = null;
    this.baseCache = null;
    this.sprites = [];
    this._m = new Float64Array(6);
  }

  setMaxDpr(v) {
    this.maxDpr = v;
  }

  /** 返回 true 表示尺寸确实发生了变化 */
  resize() {
    const rect = this.canvas.getBoundingClientRect();
    const W = Math.max(1, Math.round(rect.width));
    const H = Math.max(1, Math.round(rect.height));
    const dpr = Math.min(window.devicePixelRatio || 1, this.maxDpr);
    const v = this.view;
    if (W === v.W && H === v.H && dpr === v.dpr && this.bgCache) return false;

    this.canvas.width = Math.round(W * dpr);
    this.canvas.height = Math.round(H * dpr);
    v.W = W;
    v.H = H;
    v.dpr = dpr;

    // ---- 布局：整株蒲公英（花球顶 → 花茎底）占页面高度的 3/5，位于画面右侧约 1/3 处 ----
    const landscape = W / H >= 1;
    const R = BASE_GEOM.ballRadius;
    const plantBase = BASE_GEOM.stemBottomY - (BASE_GEOM.ball.y - R); // 花球顶到花茎底（素材像素）
    let k = ((this.opts.plantHeight || TUNING.plantHeight) * H) / plantBase;
    k = Math.min(k, (landscape ? 0.4 * W : 0.74 * W) / (2 * R)); // 竖屏时避免花球过宽
    const cx = this.opts.cxRatio ? W * this.opts.cxRatio : landscape ? W * 0.76 : W * 0.6;
    const bottomY = H * (this.opts.bottomRatio || 0.945); // 花茎底端落在草地里
    v.k = k;
    v.offX = cx - k * BASE_GEOM.ball.x;
    v.offY = bottomY - k * BASE_GEOM.stemBottomY;
    const cy = v.offY + k * BASE_GEOM.ball.y;
    v.ballLeft = cx - R * k * 1.25;
    v.ballCx = cx;
    v.ballCy = cy;
    v.ballD = 2 * R * k;

    this._buildBackground();
    this._buildBase();
    this._buildSprites();
    return true;
  }

  _buildBackground() {
    const { W, H, dpr } = this.view;
    if (this.opts.transparent) {
      const t = document.createElement('canvas');
      t.width = Math.round(W * dpr);
      t.height = Math.round(H * dpr);
      this.bgCache = t;
      return;
    }
    const img = this.images.background;
    const c = document.createElement('canvas');
    c.width = this.canvas.width;
    c.height = this.canvas.height;
    const scale = Math.max(c.width / img.naturalWidth, c.height / img.naturalHeight);
    const sw = c.width / scale;
    const sh = c.height / scale;
    // 竖屏时偏向保留右侧（蒲公英所在一侧）与草地
    const focusX = W / H >= 1 ? 0.5 : 0.62;
    const sx = (img.naturalWidth - sw) * focusX;
    const sy = (img.naturalHeight - sh) * 0.5;
    this.bgCache = resizeHQ(img, Math.max(0, sx), Math.max(0, sy), Math.min(sw, img.naturalWidth), Math.min(sh, img.naturalHeight), c.width, c.height);
  }

  _buildBase() {
    const { k, dpr } = this.view;
    const img = this.images.base;
    const dw = img.naturalWidth * k * dpr;
    const dh = img.naturalHeight * k * dpr;
    const c = resizeHQ(img, 0, 0, img.naturalWidth, img.naturalHeight, dw, dh);
    if (this.opts.noStemFade) {
      this.baseCache = c;
      return;
    }
    // 花茎底端渐隐，像是长在草丛里，而不是一根被截断的茎
    const g = c.getContext('2d');
    const yEnd = BASE_GEOM.stemBottomY * k * dpr + 3 * dpr;
    const grad = g.createLinearGradient(0, yEnd - 130 * k * dpr, 0, yEnd);
    grad.addColorStop(0, 'rgba(0,0,0,0)');
    grad.addColorStop(1, 'rgba(0,0,0,1)');
    g.globalCompositeOperation = 'destination-out';
    g.fillStyle = grad;
    g.fillRect(0, yEnd - 130 * k * dpr, c.width, c.height);
    this.baseCache = c;
  }

  /**
   * 每种种子素材 → 直立精灵（茎朝下、绒毛伞朝上，枢轴=茎顶）。
   * 拆成三段：T（绒毛伞+茎顶）、M（茎中段的一小条原图像素，可沿长度拉伸）、B（茎下段+小种子）。
   * 这样每颗种子都有参考图那样细长的"喙"；像素全部来自原素材。
   */
  _buildSprites() {
    const { k, dpr } = this.view;
    const sc = TUNING.seedScale * k * dpr; // 素材像素 → 设备像素
    const soften = (c) => {
      const small = resizeHQ(c, 0, 0, c.width, c.height, Math.max(2, c.width * 0.45), Math.max(2, c.height * 0.45));
      const o = document.createElement('canvas');
      o.width = c.width;
      o.height = c.height;
      const g = o.getContext('2d');
      g.imageSmoothingEnabled = true;
      g.imageSmoothingQuality = 'high';
      g.drawImage(small, 0, 0, o.width, o.height);
      return o;
    };
    const tint = (c, color) => {
      const o = document.createElement('canvas');
      o.width = c.width;
      o.height = c.height;
      const g = o.getContext('2d');
      g.drawImage(c, 0, 0);
      g.globalCompositeOperation = 'source-atop';
      g.fillStyle = color;
      g.fillRect(0, 0, o.width, o.height);
      return o;
    };
    const UP = 500;
    const HALF = 520;
    const kinds = { front: [], lit: [], shade: [], back: [] };
    SEED_DEFS.forEach((def, i) => {
      const b = def.bbox;
      const S = STALK_NATIVE[i];
      const thetaS = Math.atan2(def.junction.x - def.attach.x, -(def.junction.y - def.attach.y));
      const bw = b.x1 - b.x0;
      const bh = b.y1 - b.y0;
      const small = resizeHQ(this.images.seeds[i], b.x0, b.y0, bw, bh, bw * sc, bh * sc);
      const W = Math.ceil(HALF * 2 * sc);
      const Hh = Math.ceil((UP + S + 50) * sc);
      const U = document.createElement('canvas');
      U.width = W;
      U.height = Hh;
      const g = U.getContext('2d');
      g.imageSmoothingEnabled = true;
      g.imageSmoothingQuality = 'high';
      g.translate(HALF * sc, UP * sc);
      g.rotate(-thetaS); // 把弯斜的茎转成竖直
      g.drawImage(small, -(def.junction.x - b.x0) * sc, -(def.junction.y - b.y0) * sc);

      // 茎中段条带的水平位置（按透明度加权）
      const y0 = Math.round((UP + S * 0.32) * sc);
      const y1 = Math.max(y0 + 2, Math.round((UP + S * 0.5) * sc));
      const row = g.getImageData(0, y0, W, y1 - y0).data;
      let sumA = 0, sumX = 0, minX = W, maxX = 0;
      for (let y = 0; y < y1 - y0; y++) {
        for (let x = 0; x < W; x++) {
          const al = row[(y * W + x) * 4 + 3];
          if (al > 30) {
            sumA += al;
            sumX += al * x;
            if (x < minX) minX = x;
            if (x > maxX) maxX = x;
          }
        }
      }
      const cxStalk = sumA > 0 ? sumX / sumA : HALF * sc;
      const stripW = Math.max(3, Math.ceil(maxX - minX + 3));
      const geo = {
        halfWd: HALF * sc,
        upd: UP * sc,
        S: S * sc,
        tT: 150 * sc,
        Ms0: S * 0.32 * sc,
        Ms1: S * 0.5 * sc,
        Bs: S * 0.7 * sc,
        stripX: Math.max(0, Math.round(cxStalk - stripW / 2)),
        stripW,
        stripCx: cxStalk - HALF * sc,
      };
      const mk = (canvas) => ({ U: canvas, ...geo });
      kinds.front.push(mk(U));
      kinds.lit.push(mk(tint(U, 'rgba(255,236,196,0.16)')));
      kinds.shade.push(mk(tint(U, 'rgba(150,178,212,0.30)')));
      kinds.back.push(mk(tint(U, 'rgba(232,218,190,0.20)'))); // 背面：不柔化，只偏冷，保留绒毛丝
    });
    this.sprites = kinds;
  }

  /** 以茎顶（绒毛伞中心）为枢轴；w=整体缩放，Ld=茎顶到小种子的距离（精灵局部像素） */
  _drawSeed(ctx, sp, x, y, ang, w, Ld, alpha) {
    const dpr = this.view.dpr;
    const ca = Math.cos(ang) * w;
    const sa = Math.sin(ang) * w;
    ctx.setTransform(ca, sa, -sa, ca, x * dpr, y * dpr);
    ctx.globalAlpha = alpha;
    const U = sp.U;
    const W = U.width;
    const Bh = U.height - (sp.upd + sp.Bs);
    const by = Ld - (sp.S - sp.Bs);
    const my0 = sp.tT - 1;
    const my1 = by + 1;
    if (my1 > my0) {
      const tw = sp.stripW * 2.2;
      ctx.drawImage(U, sp.stripX, sp.upd + sp.Ms0, sp.stripW, sp.Ms1 - sp.Ms0, sp.stripCx - tw / 2, my0, tw, my1 - my0);
    }
    ctx.drawImage(U, 0, sp.upd + sp.Bs, W, Bh, -sp.halfWd, by, W, Bh);
    ctx.drawImage(U, 0, 0, W, sp.upd + sp.tT, -sp.halfWd, -sp.upd, W, sp.upd + sp.tT);
  }

  _drawPass(ctx, ps, back) {
    const v = this.view;
    const seeds = ps.seeds;
    const order = ps.drawOrder;
    const kd = v.k * v.dpr;
    for (let n = 0; n < order.length; n++) {
      const s = seeds[order[n]];
      if (s.state === SeedState.GONE) continue;
      if (s.layerBack !== back) continue;
      const sp = this.sprites[s.kind][s.variant];
      const Ld = (s.L * kd) / s.sx;
      if (s.state === SeedState.ATTACHED) {
        if (s.vis <= 0.001) continue;
        const f = 0.82 + 0.18 * s.vis;
        const a = s.angle + s.lean;
        const jx = s.ax + Math.sin(a) * s.L * f;
        const jy = s.ay - Math.cos(a) * s.L * f;
        this._drawSeed(ctx, sp, v.offX + v.k * jx, v.offY + v.k * jy, a, s.sx * f, Ld, s.depthAlpha * s.vis);
      } else {
        s.alpha += (0.95 - s.alpha) * 0.02;
        this._drawSeed(ctx, sp, s.x, s.y, s.ang, s.cx * (s.flutter || 1), Ld * s.beak, s.alpha);
      }
    }
  }

  render(ps) {
    const ctx = this.ctx;
    const v = this.view;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalAlpha = 1;
    ctx.drawImage(this.bgCache, 0, 0);

    this._drawPass(ctx, ps, true);

    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalAlpha = 1;
    ctx.drawImage(this.baseCache, Math.round(v.offX * v.dpr), Math.round(v.offY * v.dpr));

    this._drawPass(ctx, ps, false);
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalAlpha = 1;
  }
}
