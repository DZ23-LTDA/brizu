/**
 * Configuração central das lojas de aplicativo.
 *
 * ORIGEM COMPARTILHADA com `dz23barber` e `dz23-beleza`. Nada confere que os
 * repositórios sigam iguais. Este arquivo mudou aqui depois da origem (último
 * ajuste, pelo histórico do git: 2026-11-23): não presuma igualdade; ao copiar
 * para lá, compare antes.
 *
 * Os aplicativos AINDA NÃO estão publicados. Por isso as duas constantes
 * nascem vazias e a seção de divulgação renderiza o estado "em breve" — nenhum
 * badge clicável, nenhuma URL inventada, nenhum `href="#"`.
 *
 * Quando as URLs oficiais existirem, basta preencher as variáveis de ambiente
 * `ANDROID_STORE_URL` e `IOS_APP_STORE_URL` (ou as versões `VITE_` para o
 * cliente). A seção passa a exibir os badges sozinha, sem redesenho.
 *
 * `FAKE_APP_STORE_LINKS=0` e `FAKE_GOOGLE_PLAY_LINKS=0` são garantidos por
 * construção: só é aceito o que casar com o domínio oficial de cada loja.
 */

export type StoreLinks = {
  android: string | null;
  ios: string | null;
  /** `true` quando pelo menos uma loja já tem URL oficial configurada. */
  anyAvailable: boolean;
};

const ANDROID_HOSTS = ["play.google.com"];
const IOS_HOSTS = ["apps.apple.com", "itunes.apple.com"];

/**
 * Aceita a URL apenas se for https e apontar para o domínio real da loja.
 * Qualquer outra coisa — inclusive "#", string vazia ou um placeholder — é
 * tratada como ausência de link, e o badge não vira clicável.
 */
function officialStoreUrl(value: string | undefined, hosts: string[]): string | null {
  if (!value) return null;
  try {
    const url = new URL(value.trim());
    if (url.protocol !== "https:") return null;
    if (!hosts.includes(url.hostname)) return null;
    return url.toString();
  } catch {
    return null;
  }
}

function readEnv(name: string): string | undefined {
  const fromImport = (import.meta.env as Record<string, string | undefined>)[`VITE_${name}`];
  if (fromImport) return fromImport;
  if (typeof process !== "undefined") return process.env[name];
  return undefined;
}

export function getStoreLinks(): StoreLinks {
  const android = officialStoreUrl(readEnv("ANDROID_STORE_URL"), ANDROID_HOSTS);
  const ios = officialStoreUrl(readEnv("IOS_APP_STORE_URL"), IOS_HOSTS);
  return { android, ios, anyAvailable: !!(android ?? ios) };
}

/** Exposto para teste: a validação não pode aceitar link fictício. */
export const __testing = { officialStoreUrl };
