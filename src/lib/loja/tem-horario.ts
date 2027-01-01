/**
 * Regras do "tem horário" da vitrine (R57) que valem dos dois lados: a entrada do servidor e a
 * página que monta o pedido. Sem nada de servidor aqui (o cálculo está em tem-horario.server.ts).
 */
import { dataValida, FUSO_PLATAFORMA, hojeNaLoja, somarDias } from "@/lib/shop-clock";

export const MAX_LOJAS_POR_PEDIDO = 24;
const JANELA_DE_DIAS = 30;

/**
 * Por loja: `tem` e o `primeiro` horário. `incerto: true` (só presente quando verdadeiro, sempre com
 * tem false e primeiro null) = a loja NÃO foi conferida agora (sem capacidade ou falha): a página não
 * pode dizer "sem horário" nem guardar a resposta.
 */
export type TemHorario = { shopId: string; tem: boolean; primeiro: string | null; incerto?: true };

/**
 * O dia pedido está entre hoje e hoje+30? O calendário da BUSCA é o da plataforma (Brasília), um só para
 * lojas de vários fusos na mesma página; cada loja responde por esse dia no relógio dela.
 */
export function diaNaJanela(dia: string, agora: number): boolean {
  if (!dataValida(dia)) return false;
  const hoje = hojeNaLoja(new Date(agora), FUSO_PLATAFORMA);
  return dia >= hoje && dia <= somarDias(hoje, JANELA_DE_DIAS);
}

/**
 * O nome do serviço como texto literal: sem os curingas do LIKE e do PostgREST (% _ * \), sem
 * espaços repetidos, em minúsculas. Menos de 2 letras não é um serviço (seria "todos").
 */
export function normalizarServico(servico: string): string {
  const limpo = servico
    .replace(/[%_*\\]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
  return limpo.length >= 2 ? limpo : "";
}
