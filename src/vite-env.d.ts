/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly VITE_PALETTE?: string;
  /** 测试服构建标记 (vite build --mode single): 剔除在线对战入口 */
  readonly VITE_SINGLE?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
