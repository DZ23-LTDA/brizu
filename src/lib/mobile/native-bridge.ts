import { platform, clearSecrets } from "@/lib/conta/secure-storage";
import { sanitizeInternalRedirect } from "@/lib/conta/safe-redirect";

/**
 * Ponte entre o shell nativo (Capacitor) e a aplicação.
 *
 * ORIGEM COMPARTILHADA com `dz23barber` e `dz23-beleza`. Nada confere que os
 * repositórios sigam iguais. Este arquivo mudou aqui depois da origem (último
 * ajuste, pelo histórico do git: 2026-12-17): não presuma igualdade; ao copiar
 * para lá, compare antes.
 *
 * CONTEXTO: os plugins `@capacitor/app`, `@capacitor/push-notifications`,
 * `@capacitor/status-bar` e `@capacitor/splash-screen` estavam instalados e
 * configurados em `capacitor.config.ts` — e NENHUM deles era chamado em lugar
 * nenhum do código. `secure-storage.ts` também não tinha um único importador.
 * Ou seja: o deep link abria o app e não navegava para lugar algum, o token de
 * push nunca era registrado, e a splash dependia só do timeout. Capacidade
 * declarada e não ligada é o mesmo que botão sem ação.
 *
 * Tudo aqui é no-op na web: `initNativeBridge()` pode ser chamado
 * incondicionalmente no root.
 */

type UnsubscribeFn = () => void;

let started = false;
const teardown: UnsubscribeFn[] = [];

/**
 * Converte a URL de um deep link no caminho interno correspondente.
 *
 * Usa a MESMA validação do redirect pós-login (`sanitizeInternalRedirect`):
 * o caminho precisa ser interno, sem host, sem esquema e sem barra invertida.
 * Um link `https://dz23beleza.com.br/b/salao` vira `/b/salao`; qualquer coisa
 * que tente escapar da origem devolve `null` e é ignorada.
 */
export function deepLinkToPath(url: string, allowedHosts: string[]): string | null {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }

  // Esquema privado (`dz23beleza://rota`): o host vira o primeiro segmento.
  if (parsed.protocol !== "https:") {
    const combined = `/${parsed.host}${parsed.pathname}`.replace(/\/+/g, "/");
    return sanitizeInternalRedirect(`${combined}${parsed.search}${parsed.hash}`);
  }

  const host = parsed.hostname.toLowerCase();
  const allowed = allowedHosts.some((h) => host === h || host.endsWith(`.${h}`));
  if (!allowed) return null;

  return sanitizeInternalRedirect(`${parsed.pathname}${parsed.search}${parsed.hash}`);
}

export type NativeBridgeOptions = {
  /** Hosts que podem originar um deep link para dentro do app. */
  allowedHosts: string[];
  /** Navegação interna da aplicação. */
  navigate: (path: string) => void;
  /**
   * Chamado quando o app volta do segundo plano ou abre por deep link
   * autenticado. Precisa revalidar a sessão CONTRA O SERVIDOR — abrir uma tela
   * autenticada só porque existe token local é confiar no cliente.
   */
  revalidateSession: () => void | Promise<void>;
};

export async function initNativeBridge(options: NativeBridgeOptions): Promise<void> {
  if (started) return;
  if ((await platform()) === "web") return;
  started = true;

  const [{ App }, statusBar, splash] = await Promise.all([
    import("@capacitor/app"),
    import("@capacitor/status-bar").catch(() => null),
    import("@capacitor/splash-screen").catch(() => null),
  ]);

  // A splash some quando a aplicação está de pé, não por cronômetro.
  await splash?.SplashScreen.hide().catch(() => undefined);
  await statusBar?.StatusBar.setOverlaysWebView({ overlay: false }).catch(() => undefined);

  const urlOpen = await App.addListener("appUrlOpen", (event) => {
    const path = deepLinkToPath(event.url, options.allowedHosts);
    if (!path) return;
    void Promise.resolve(options.revalidateSession()).finally(() => options.navigate(path));
  });
  teardown.push(() => void urlOpen.remove());

  const stateChange = await App.addListener("appStateChange", ({ isActive }) => {
    // Ao voltar do segundo plano a sessão pode ter expirado ou sido revogada.
    if (isActive) void options.revalidateSession();
  });
  teardown.push(() => void stateChange.remove());

  const backButton = await App.addListener("backButton", ({ canGoBack }) => {
    if (canGoBack) window.history.back();
    else void App.exitApp();
  });
  teardown.push(() => void backButton.remove());
}

export function stopNativeBridge(): void {
  while (teardown.length) teardown.pop()?.();
  started = false;
}

/**
 * Limpeza de saída no app nativo: Keychain/Keystore e registro de push.
 * Chamada pelo logout — sem isso o próximo usuário do aparelho herdaria
 * o que ficou gravado.
 */
export async function nativeLogoutCleanup(): Promise<void> {
  const { marcarPushNativoComoNaoRegistrado } = await import("@/lib/mobile/native-push");
  marcarPushNativoComoNaoRegistrado();
  if ((await platform()) === "web") return;
  await clearSecrets().catch(() => undefined);
  try {
    const { PushNotifications } = await import("@capacitor/push-notifications");
    await PushNotifications.removeAllListeners();
    await PushNotifications.unregister();
  } catch {
    /* plugin ausente: nada a limpar */
  }
}
