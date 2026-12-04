/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly VITE_ENABLE_DEV_STUDIO?: string;
  readonly VITE_BUILD_BRANCH?: string;
  readonly VITE_DEV_STUDIO_URL?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
