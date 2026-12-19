const BASE = import.meta.env.BASE_URL;

export const ASSETS = {
  background: `${BASE}assets/background.png`,
  base: `${BASE}assets/dandelion_base.png`,
  seeds: [
    `${BASE}assets/dandelion_seed.png`,
    `${BASE}assets/dandelion_seed_02.png`,
    `${BASE}assets/dandelion_seed_03.png`,
  ],
};

/**
 * 三种种子素材的几何信息（单位：素材原始像素）
 * - attach：小种子（瘦果）底端，附着在花托上的点
 * - junction：茎顶 / 绒毛辐射中心
 * - bbox：非透明区域包围盒（含少量边距），用于裁剪出精灵图
 * 由素材 alpha 通道与叠加图人工校验得出。
 */
export const SEED_DEFS = [
  { attach: { x: 490, y: 1056 }, junction: { x: 688, y: 565 }, bbox: { x0: 196, y0: 101, x1: 1125, y1: 1077 } },
  { attach: { x: 440, y: 1072 }, junction: { x: 686, y: 578 }, bbox: { x0: 259, y0: 98, x1: 1160, y1: 1091 } },
  { attach: { x: 440, y: 1100 }, junction: { x: 687, y: 576 }, bbox: { x0: 211, y0: 50, x1: 1150, y1: 1120 } },
];

/** 花托素材（dandelion_base.png, 941×1672）中的关键坐标 */
export const BASE_GEOM = {
  width: 941,
  height: 1672,
  disc: { x: 472, y: 326 }, // 花托圆盘中心（种子附着区域）
  ball: { x: 472, y: 292 }, // 花球球心
  ballRadius: 392, // 花球视觉半径（用于屏幕布局）
  stemBottomY: 1611,
};

export const TUNING = {
  layoutSeed: 20240617, // 固定随机种子 → 每轮重生形状一致
  seedCount: 118,
  seedCountSmall: 100, // 小屏/低端设备
  plantHeight: 0.6, // 整株蒲公英（花球顶 → 花茎底）占页面高度的比例
  seedScale: 0.15, // 种子精灵相对原图的缩放（花托素材坐标系）
  junctionRadius: 300, // 茎顶到球心的距离（花托素材坐标系）
  bottomExclude: 0.52, // 球体下方（花茎一侧）不放种子：dir.y > 该值被排除

  // 吹气 → 释放
  seedsPerEnergy: 30, // 每单位累计能量释放的种子数
  releasePower: 1.3, // 强度的非线性指数
  maxReleasePerSec: 50, // 最大释放速率（避免瞬间爆开）

  // 风速（单位：屏幕宽度 / 秒）
  ambientSpeed: 0.052,
  windSpeed: 0.36,
  windAttack: 0.22,
  windRelease: 1.7,

  // 松动 → 脱离
  loosenMin: 0.22,
  loosenMax: 0.75,
  leanWind: 0.2, // 未脱落种子在风中向下风侧倾斜的最大弧度

  emptyHold: 2.0, // 空花托停留秒数
  regenSpread: 1.9, // 重生：种子出现的时间跨度
  regenFade: 0.95, // 单颗种子渐显时长
  regenTail: 0.45,
};
