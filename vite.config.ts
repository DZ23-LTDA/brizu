// @lovable.dev/vite-tanstack-config already includes the following — do NOT add them manually
// or the app will break with duplicate plugins:
//   - tanstackStart, viteReact, tailwindcss, tsConfigPaths, nitro (build-only using cloudflare as a default target),
//     componentTagger (dev-only), VITE_* env injection, @ path alias, React/TanStack dedupe,
//     error logger plugins, and sandbox detection (port/host/strictPort).
// You can pass additional config via defineConfig({ vite: { ... }, etc... }) if needed.
import { defineConfig } from "@lovable.dev/vite-tanstack-config";
import { VitePWA } from "vite-plugin-pwa";

export default defineConfig({
  // G6 item 9: o Nitro grava .br e .gz dos arquivos públicos (JS, CSS, SVG,
  // fontes) no build e entrega a versão comprimida a quem aceita. Sem isso o
  // servidor Node manda ~900 KiB de JS cru por página no 4G.
  nitro: {
    compressPublicAssets: { gzip: true, brotli: true },
  },
  tanstackStart: {
    server: {
      entry: "server",
      preset: "node-server",
    },
  },
  vite: {
    plugins: [
      VitePWA({
        registerType: "autoUpdate",
        injectRegister: null,
        filename: "sw.js",
        devOptions: { enabled: false },
        workbox: {
          // Não pré-cachear HTML/SSR — só assets buildados.
          globPatterns: ["**/*.{js,css,woff,woff2,ttf,otf,svg,png,jpg,jpeg,webp,avif,ico}"],
          cacheId: "dz23-barber",
          // Navegação privada nunca usa cache; Web Push mantém seu handler existente.
          importScripts: ["/navigation-handler.js", "/push-handler.js"],
          // Exclui rotas dinâmicas / SSR / API.
          navigateFallback: null,
          cleanupOutdatedCaches: true,
          clientsClaim: true,
          skipWaiting: true,
          // O precache contém somente arquivos públicos do build. Não guardar
          // respostas dinâmicas, imagens privadas ou recursos de outros hosts.
          runtimeCaching: [],
        },
      }),
    ],
  },
});
