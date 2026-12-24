import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";

/**
 * The production CSP in index.html forbids inline scripts and remote connections.
 * The dev server needs the React refresh preamble (inline) and the HMR websocket,
 * so the policy is relaxed only while serving.
 */
function devCsp(): Plugin {
  return {
    name: "folio-dev-csp",
    apply: "serve",
    transformIndexHtml: {
      order: "pre",
      handler(html) {
        return html
          .replace("script-src 'self'", "script-src 'self' 'unsafe-inline'")
          .replace("connect-src 'self'", "connect-src 'self' ws://localhost:* http://localhost:*");
      },
    },
  };
}

export default defineConfig({
  base: "./",
  plugins: [react(), devCsp()],
  define: {
    __BJPDF_PRODUCT_NAME__: JSON.stringify(process.env.VITE_BJPDF_PRODUCT_NAME || ""),
  },
  build: {
    outDir: "dist",
    emptyOutDir: true,
    target: "esnext",
    sourcemap: false,
    chunkSizeWarningLimit: 4096,
  },
  worker: { format: "es" },
  // pdfjs-dist rettes af scripts/patch-pdfjs.mjs; dev-serveren må ikke servere en gammel, forbundet kopi.
  optimizeDeps: { exclude: ["pdfjs-dist"] },
  server: { port: 5173, strictPort: true, host: "localhost" },
});
