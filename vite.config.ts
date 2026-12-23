// @lovable.dev/vite-tanstack-config already includes the following — do NOT add them manually
// or the app will break with duplicate plugins:
//   - tanstackStart, viteReact, tailwindcss, tsConfigPaths, nitro (build-only using cloudflare as a default target),
//     componentTagger (dev-only), VITE_* env injection, @ path alias, React/TanStack dedupe,
//     error logger plugins, and sandbox detection (port/host/strictPort).
// You can pass additional config via defineConfig({ vite: { ... }, etc... }) if needed.
import { defineConfig } from "@lovable.dev/vite-tanstack-config";
import { VitePWA } from "vite-plugin-pwa";
import { preloadDoFechoInteiro } from "./scripts/vite/preload-do-fecho";
import { semCssNoImportDinamico } from "./scripts/vite/sem-css-no-import-dinamico";

/**
 * G6 item 9: o Nitro grava .br e .gz dos arquivos públicos (JS, CSS, SVG,
 * fontes) no build e entrega a versão comprimida a quem aceita. Sem isso o
 * servidor Node manda ~900 KiB de JS cru por página no 4G.
 *
 * O tipo de `nitro` em @lovable.dev/vite-tanstack-config declara só preset,
 * output e cloudflare ("narrow on purpose"), mas o wrapper repassa o objeto
 * inteiro ao nitro() de nitro/vite (dist/index.js: `{ defaultPreset, ...userNitroOpts }`),
 * e o Nitro aceita compressPublicAssets. Prova: o build grava os .br/.gz em
 * .output/public/assets. Por isso o objeto é tipado aqui, com a forma real, e
 * entra no defineConfig por um cast estreito para o tipo do wrapper.
 */
type OpcoesDoNitroDoWrapper = Exclude<
  Parameters<typeof defineConfig>[0] extends infer O
    ? O extends { nitro?: infer N }
      ? N
      : never
    : never,
  boolean | undefined
>;
const nitroComCompressao: { compressPublicAssets: { gzip: boolean; brotli: boolean } } = {
  compressPublicAssets: { gzip: true, brotli: true },
};

export default defineConfig({
  nitro: {
    ...nitroComCompressao,
    plugins: ["./server/plugins/conferir-ambiente.ts"],
  } as OpcoesDoNitroDoWrapper,
  tanstackStart: {
    server: {
      entry: "server",
      preset: "node-server",
      // O CSS da rota vai dentro do HTML: o visitante novo não espera uma folha de
      // estilo (que dividia a banda com os scripts) para ver a primeira tela. A
      // folha "?url" do __root fazia o navegador esperar por ela antes de pintar.
      build: { inlineCss: true },
    },
  },
  vite: {
    plugins: [
      preloadDoFechoInteiro(),
      // O CSS já vem no HTML (inlineCss): sem isto, o import dinâmico pedia a folha de novo por <link>.
      semCssNoImportDinamico(),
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
