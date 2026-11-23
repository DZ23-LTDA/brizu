/**
 * Origem e RP ID das passkeys (login por biometria).
 *
 * O navegador só aceita a passkey se o RP ID for o host da página (ou um domínio
 * pai dele) e a origem esperada bater com a da página. Regras:
 * - origem: WEBAUTHN_ORIGIN, senão PUBLIC_SITE_URL, senão o endereço do Brizu;
 *   normalizada para esquema+host+porta. www.brizu.com.br vira brizu.com.br,
 *   porque o servidor redireciona o www e a passkey precisa ser do endereço principal.
 * - RP ID: WEBAUTHN_RP_ID se for um host puro (sem esquema, porta ou caminho) e
 *   compatível com a origem; senão o host da origem.
 */
import { MARCA } from "@/lib/marca";

type Ambiente = {
  WEBAUTHN_ORIGIN?: string;
  PUBLIC_SITE_URL?: string;
  WEBAUTHN_RP_ID?: string;
};

function origemNormalizada(bruta: string | undefined): string {
  let url: URL;
  try {
    url = new URL(bruta || MARCA.origem);
  } catch {
    url = new URL(MARCA.origem);
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") url = new URL(MARCA.origem);
  if (url.hostname === MARCA.hostWww) return MARCA.origem;
  return url.origin;
}

const HOST_PURO =
  /^(?=.{1,253}$)[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)*$/i;

export function configuracaoPasskey(env: Ambiente): { origem: string; rpId: string } {
  const origem = origemNormalizada(env.WEBAUTHN_ORIGIN || env.PUBLIC_SITE_URL);
  const host = new URL(origem).hostname;
  const explicito = env.WEBAUTHN_RP_ID?.trim().toLowerCase();
  const compativel =
    explicito &&
    HOST_PURO.test(explicito) &&
    (host === explicito || host.endsWith(`.${explicito}`));
  return { origem, rpId: compativel ? explicito : host };
}
