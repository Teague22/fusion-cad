import { defineConfig } from "vite";

// GitHub Pages project site is served from /fusion-cad/.
// `vite` keeps `/`. Production builds default to the Pages base path.
const pagesBase =
  process.env.PAGES_BASE ??
  (process.env.NODE_ENV === "production" ? "/fusion-cad/" : "/");

export default defineConfig({
  base: pagesBase,
  worker: {
    format: "es",
  },
  optimizeDeps: {
    exclude: ["replicad-opencascadejs"],
  },
  build: {
    target: "es2022",
    sourcemap: true,
    assetsInlineLimit: 0,
  },
  server: {
    port: 5173,
    host: "127.0.0.1",
  },
  preview: {
    port: 4173,
    host: "127.0.0.1",
  },
});
