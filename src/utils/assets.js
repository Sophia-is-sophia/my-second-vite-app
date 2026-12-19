import { ASSETS } from '../config.js';

function loadImage(url) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.decoding = 'async';
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error(`素材加载失败：${url}`));
    img.src = url;
  });
}

export async function loadAssets() {
  const [background, base, ...seeds] = await Promise.all([
    loadImage(ASSETS.background),
    loadImage(ASSETS.base),
    ...ASSETS.seeds.map(loadImage),
  ]);
  return { background, base, seeds };
}
