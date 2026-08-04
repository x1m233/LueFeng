import { defineConfig } from 'vite';
import { resolve } from 'path';

export default defineConfig({
  // 相对路径资源引用，构建产物可部署到任意子路径/服务器
  base: './',
  resolve: {
    alias: {
      '@core': resolve(__dirname, 'src/core'),
      '@engine': resolve(__dirname, 'src/engine'),
      '@config': resolve(__dirname, 'src/config'),
      '@net': resolve(__dirname, 'src/net'),
      '@ui': resolve(__dirname, 'src/ui'),
    },
  },
  server: {
    host: true, // 允许手机局域网访问
    port: 5173,
  },
  build: {
    target: 'es2020',
    // 每次构建清空旧产物, 避免 assets 里堆积历史 hash 文件
    emptyOutDir: true,
    // 移动端首屏体积敏感，分块打包
    rollupOptions: {
      output: {
        manualChunks: {
          pixi: ['pixi.js'],
        },
      },
    },
  },
});
