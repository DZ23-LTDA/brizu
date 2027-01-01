/**
 * Intervalo mínimo entre sessões do mesmo pacote (item 1.702): os textos. Quem decide é o banco
 * (private.brizu_conflito_de_intervalo, migração 20261124003702).
 */
import { dataPorExtenso } from "@/lib/agenda/expediente/dia-especial";

/** A recusa, ao marcar ou mover, que a equipe pode confirmar. */
export function avisoDoIntervaloParaEquipe(r: { sessao: string; primeira_data: string }): string {
  return `Este pacote pede um intervalo entre sessões, e há outra em ${dataPorExtenso(r.sessao)}. A primeira data que respeita o intervalo é ${dataPorExtenso(r.primeira_data)}. Confirme só se for o combinado.`;
}

/** A recusa sem confirmação (app, link e Sofia, com o cliente ou com a equipe), ou null se o código é outro. */
export function recusaDoIntervalo(codigo: string): string | null {
  const data = /^intervalo_sessoes:(\d{4}-\d{2}-\d{2})$/.exec(codigo)?.[1];
  return data
    ? `O pacote pede um intervalo entre as sessões. Escolha a partir de ${dataPorExtenso(data)}.`
    : null;
}
