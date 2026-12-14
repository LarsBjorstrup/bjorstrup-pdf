/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly VITE_BJPDF_PRODUCT_NAME?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}

