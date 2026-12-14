/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly VITE_SYNC_URL?: string;
  readonly VITE_SCOPE?: string;
  readonly VITE_CURRENCY?: string;
  readonly VITE_DEVICE_A_TOKEN?: string;
  readonly VITE_DEVICE_B_TOKEN?: string;
  readonly VITE_VIEWER_TOKEN?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
