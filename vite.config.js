import { defineConfig } from 'vite';

// `npm run dev:https` 会启用自签名证书，方便用手机通过局域网 IP 测试麦克风
// （移动端浏览器只允许在 HTTPS 或 localhost 下使用麦克风）。
export default defineConfig(async () => {
  const plugins = [];
  if (process.env.DEV_HTTPS) {
    const { default: basicSsl } = await import('@vitejs/plugin-basic-ssl');
    plugins.push(basicSsl());
  }
  return {
    base: './',
    plugins,
    server: { host: true, port: 5173 },
    build: { target: 'es2019', chunkSizeWarningLimit: 800 },
  };
});
