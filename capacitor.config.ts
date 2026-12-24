import type { CapacitorConfig } from "@capacitor/cli";

/**
 * Brizu — configuração dos aplicativos nativos (Android e iOS).
 *
 * ARQUITETURA
 * O Brizu é um app com renderização no servidor (TanStack Start + Nitro).
 * Empacotar o HTML estático dentro do binário quebraria o SSR, as rotas dinâmicas
 * e o fluxo de callback do OAuth. Por isso o shell nativo carrega a origem de
 * produção (`server.url`) e adiciona, por cima, as capacidades que só existem no
 * nativo: push, armazenamento seguro, deep link, câmera, estado de rede.
 *
 * `webDir` aponta para o build publicado apenas para satisfazer o CLI e servir de
 * fallback offline — a navegação real acontece contra a origem.
 *
 * ATENÇÃO DE PUBLICAÇÃO: lojas rejeitam app que seja só um site embrulhado. O que
 * justifica a publicação aqui são as capacidades nativas (push, biometria,
 * câmera para foto do cliente, agenda offline). A auditoria das lojas
 * (docs/lojas/auditoria-lojas-2026-11-26.md, item 5) diz o que ainda não está
 * instalado e precisa estar resolvido antes de submeter.
 */

const PRODUCTION_ORIGIN = "https://brizu.com.br";

const config: CapacitorConfig = {
  appId: "br.com.brizu.app",
  appName: "Brizu",
  // Marca do app no user agent: o servidor e a página reconhecem o app e não
  // oferecem a compra de planos nele (regra das lojas — src/lib/infra/app-nativo.ts).
  // Mantenha igual a MARCA_APP_NATIVO.
  appendUserAgent: "BrizuApp",
  webDir: ".output/public",

  server: {
    // HTTPS obrigatório: sem isso o Android bloqueia tráfego em texto claro e o
    // service worker/push não funcionam.
    url: PRODUCTION_ORIGIN,
    cleartext: false,
    androidScheme: "https",
    iosScheme: "https",
    // Só a origem do produto é navegável dentro do webview. Qualquer outro link
    // (inclusive sites de outras marcas da DZ23) abre no navegador do sistema.
    allowNavigation: ["brizu.com.br", "*.brizu.com.br"],
  },

  android: {
    // Nunca permitir HTTP em claro, nem mesmo em depuração.
    allowMixedContent: false,
    captureInput: true,
    webContentsDebuggingEnabled: false,
  },

  ios: {
    contentInset: "always",
    limitsNavigationsToAppBoundDomains: true,
    scrollEnabled: true,
  },

  plugins: {
    SplashScreen: {
      launchShowDuration: 1200,
      launchAutoHide: true,
      backgroundColor: "#151a2eff",
      androidScaleType: "CENTER_CROP",
      showSpinner: false,
      splashFullScreen: true,
      splashImmersive: false,
    },
    StatusBar: {
      style: "DARK",
      backgroundColor: "#151a2e",
      overlaysWebView: false,
    },
    Keyboard: {
      // O teclado não pode cobrir o campo em foco nos formulários de ficha técnica.
      resize: "native",
      resizeOnFullScreen: true,
    },
    PushNotifications: {
      presentationOptions: ["badge", "sound", "alert"],
    },
  },
};

export default config;
