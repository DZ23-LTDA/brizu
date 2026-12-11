/**
 * URL pública canônica do app — sempre apontar para o domínio oficial.
 * NUNCA expor *.lovableproject.com ou *.lovable.app para o cliente final.
 *
 * Pode ser sobrescrita por VITE_PUBLIC_APP_URL (build) ou
 * PUBLIC_APP_URL (server runtime), mas o default é o domínio oficial.
 */
import { MARCA } from "@/lib/marca";
import { lerAmbientePublico, normalizarOrigem } from "@/lib/config/publico";

const FALLBACK = MARCA.origem;

// Cada candidato passa pela mesma normalização da fonte única (https; http só em
// localhost; preview do Lovable recusado): link compartilhado nunca sai torto.
function readEnv(): string | undefined {
  const candidatos: Array<string | undefined> = [];
  try {
    const viteEnv = (import.meta as { env?: Record<string, string | undefined> }).env;
    candidatos.push(viteEnv?.VITE_PUBLIC_APP_URL, viteEnv?.VITE_PUBLIC_SITE_URL);
  } catch {
    /* noop */
  }
  // no servidor, a mesma ordem da origem operacional (lib/config/publico.ts)
  // (no navegador lerAmbientePublico devolve undefined)
  candidatos.push(
    lerAmbientePublico("PUBLIC_SITE_URL"),
    lerAmbientePublico("SITE_ORIGIN"),
    lerAmbientePublico("PUBLIC_APP_URL"),
    lerAmbientePublico("PUBLIC_APP_HOST"),
  );
  for (const c of candidatos) {
    const origem = normalizarOrigem(c);
    if (origem) return origem;
  }
  return undefined;
}

export const PUBLIC_APP_URL: string = readEnv() ?? FALLBACK;

/** Base canônica a usar em links públicos (compartilhamento, emails, WhatsApp, OG). */
export function getPublicAppUrl(): string {
  return PUBLIC_APP_URL;
}

/**
 * Base para fluxos de auth (OAuth, link de e-mail, reset de senha).
 *
 * SEMPRE a origem ATUAL quando há navegador -- inclusive em produção.
 *
 * Devolver o domínio canônico aqui QUEBRAVA o login com Google: o site
 * O servidor redireciona o ápice para www antes do app. Ainda assim, manter a
 * origem atual aqui evita quebrar PKCE em ambientes de QA ou hosts autorizados
 * que não passam pelo redirect canônico, pois o padrão do
 * supabase-js v2 é PKCE -- o code_verifier é gravado no localStorage da
 * origem que INICIA o fluxo. Quem entrava por www era mandado de volta para
 * o ápice, outra origem, sem o verifier: a troca do code falhava e a pessoa
 * voltava para o login deslogada. Mesma armadilha vale para link de e-mail e
 * reset de senha, que também trocam code por sessão.
 *
 * Ambas as origens estão em GOTRUE_URI_ALLOW_LIST; se algum dia chegar uma
 * origem fora da lista, o GoTrue cai no SITE_URL -- o mesmo que acontecia
 * antes, nunca pior. Sem navegador (SSR, e-mail gerado no servidor) segue o
 * domínio canônico.
 */
export function getAuthRedirectBase(): string {
  if (typeof window !== "undefined" && window.location?.origin) {
    return window.location.origin;
  }
  return PUBLIC_APP_URL;
}

/**
 * Callback único para fluxos de autenticação.
 *
 * O destino final fica como parâmetro interno validado pela própria rota de
 * login. Isso permite manter a allow-list do Supabase restrita a `/login`, sem
 * autorizar qualquer caminho do domínio como callback de autenticação.
 */
export function buildAuthCallbackUrl(
  redirectPath: string,
  base: string = getAuthRedirectBase(),
): string {
  const callback = new URL("/login", base);
  callback.searchParams.set("redirect", redirectPath);
  return callback.toString();
}

export function buildPublicBookingUrl(slug: string): string {
  return `${PUBLIC_APP_URL}/agendar/${slug}`;
}

export function buildPublicProfileUrl(slug: string): string {
  return `${PUBLIC_APP_URL}/${slug}`;
}

export function buildPublicUrl(path: string): string {
  const clean = path.startsWith("/") ? path : `/${path}`;
  return `${PUBLIC_APP_URL}${clean}`;
}
