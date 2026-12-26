/**
 * Login recente: ações sensíveis da conta (excluir a conta, cadastrar passkey)
 * não aceitam um token antigo ou roubado sozinho — exigem que a pessoa tenha
 * entrado há pouco. O instante vem do `amr` do JWT do Supabase (um item por
 * método de login, com `timestamp` em segundos).
 */
export const LOGIN_RECENTE_SEGUNDOS = 15 * 60;

/** Instante (segundos) do login mais recente registrado no token, ou null. */
export function ultimoLogin(claims: Record<string, unknown>): number | null {
  const amr = Array.isArray(claims.amr) ? (claims.amr as Array<{ timestamp?: unknown }>) : [];
  const tempos = amr
    .map((a) => a?.timestamp)
    .filter((v): v is number => typeof v === "number" && Number.isFinite(v));
  return tempos.length ? Math.max(...tempos) : null;
}

/**
 * O conteúdo do access token guardado neste aparelho, só para a TELA decidir o que oferecer. Não confere
 * assinatura: quem decide de verdade é o servidor.
 */
export function conteudoDoToken(accessToken: string): Record<string, unknown> {
  try {
    const corpo = accessToken.split(".")[1]!.replaceAll("-", "+").replaceAll("_", "/");
    return JSON.parse(atob(corpo)) as Record<string, unknown>;
  } catch {
    return {};
  }
}

/**
 * A sessão nasceu de link ou de código (recuperação, convite, WhatsApp, passkey)? É a única em que o Auth troca a senha
 * sem pedir a atual; a que entrou com senha ou pelo Google precisa dela. Medido no GoTrue v2.197.0 (roteiro 0.6a).
 */
export function entrouPorLinkOuCodigo(claims: Record<string, unknown>): boolean {
  const amr = Array.isArray(claims.amr) ? (claims.amr as Array<{ method?: unknown }>) : [];
  return amr.some((a) => a?.method === "otp");
}

/** O token traz um login feito nos últimos LOGIN_RECENTE_SEGUNDOS? */
export function loginRecente(claims: Record<string, unknown>, agoraMs = Date.now()): boolean {
  const login = ultimoLogin(claims);
  return login !== null && agoraMs / 1000 - login <= LOGIN_RECENTE_SEGUNDOS;
}
