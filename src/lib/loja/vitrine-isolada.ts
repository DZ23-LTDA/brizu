import { slugReservado } from "@/lib/loja/slugs-reservados";

/**
 * Rotas da VITRINE ISOLADA (frente G1): o que o cliente abre a partir de um link
 * que a loja divulgou. Nelas só aparece a identidade da loja; nada de navegação
 * do diretório, outras lojas ou o atendimento do próprio Brizu.
 */
export const ROTAS_DA_VITRINE = [
  "/$slug",
  "/$slug_/denunciar",
  "/agendar/$shopSlug",
  "/agendamento/pagamento",
  "/checkin/$token",
  "/horario",
] as const;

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

/**
 * Login que veio do agendamento de uma loja (?redirect=/agendar/<slug>...): o
 * logo da tela de login volta para a página DESSA loja, não para a home do
 * Brizu. Recebe o redirect já sanitizado; qualquer outro caminho devolve null.
 */
export function paginaDaLojaDoRetorno(redirect: string | null | undefined): string | null {
  const m = redirect?.match(/^\/agendar\/([a-z0-9-]{1,160})(?:[/?#]|$)/);
  // nome reservado (página fixa do site) nunca é página de loja
  return m && !slugReservado(m[1]!) ? `/${m[1]}` : null;
}

/** Verdadeiro quando alguma rota casada é da vitrine isolada. */
export function emRotaDeVitrine(idsDasRotas: readonly string[]): boolean {
  return idsDasRotas.some((id) => (ROTAS_DA_VITRINE as readonly string[]).includes(id));
}
