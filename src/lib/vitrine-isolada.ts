/**
 * Rotas da VITRINE ISOLADA (frente G1): o que o cliente abre a partir de um link
 * que a loja divulgou. Nelas só aparece a identidade da loja; nada de navegação
 * do diretório, outras lojas ou o atendimento do próprio Brizu.
 */
export const ROTAS_DA_VITRINE = ["/$slug", "/agendar/$shopSlug", "/agendamento/pagamento"] as const;
// /checkin/$token fica de fora por ora: não tem cabeçalho global, mas também não
// tem a identidade da loja (pendência registrada na G1 do PLANO).

/** Iniciais da loja por letra ou número (emoji e símbolos não viram meio caractere). */
export function iniciais(nome: string): string {
  const partes = nome
    .trim()
    .split(/\s+/)
    .map((p) => Array.from(p).filter((c) => /[\p{L}\p{N}]/u.test(c)))
    .filter((letras) => letras.length > 0);
  const letras = partes.length > 1 ? [partes[0]![0], partes[1]![0]] : (partes[0] ?? []).slice(0, 2);
  return letras.length ? letras.join("").toUpperCase() : "?";
}

/** Verdadeiro quando alguma rota casada é da vitrine isolada. */
export function emRotaDeVitrine(idsDasRotas: readonly string[]): boolean {
  return idsDasRotas.some((id) => (ROTAS_DA_VITRINE as readonly string[]).includes(id));
}
