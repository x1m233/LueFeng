import type { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  appId: 'com.junhaopk.game',
  appName: '一决钧浩',
  webDir: 'dist',
  server: {
    // 用 http://localhost 加载页面: https 页面连 ws:// 会被 WebView 当混合内容拦截
    androidScheme: 'http'
  }
};

export default config;
