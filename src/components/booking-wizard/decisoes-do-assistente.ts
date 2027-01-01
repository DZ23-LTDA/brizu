import { lojaNaoAbre } from "@/lib/comum/data-do-rascunho";
import type { Slot } from "@/lib/slots";

/**
 * Decisões do assistente de agendamento que dependem da ordem em que as coisas
 * carregam (R21, pendências do TEC-15). Funções puras, com teste próprio: a
 * rota é grande demais para montar no DOM.
 */

/**
 * O que fazer com o pedido de "voltar à confirmação" feito pelo login.
 * - `manter`: a loja ainda carrega (a restauração do rascunho ainda vai montar
 *   a escolha). Antes o pedido caía aqui, e um login feito antes de a loja
 *   carregar (modal) deixava a pessoa fora da confirmação. Vale mesmo com uma
 *   escolha montada: numa nova tentativa de carga ela pode ser a antiga.
 * - `atender`: loja carregada, horário, profissional e serviço montados, e a
 *   duração confere. A restauração monta a escolha e encerra a carga no mesmo
 *   trecho síncrono (depois do último await), então a decisão nunca vê a loja
 *   carregada com a escolha ainda por montar.
 * - `descartar`: a loja já carregou e a escolha não está pronta. O pedido não
 *   fica guardado, para uma troca de escolha mais tarde não abrir a
 *   confirmação de surpresa.
 */
export function decidirPedidoDeConfirmacao(estado: {
  carregandoLoja: boolean;
  slot: Pick<Slot, "start" | "end"> | null;
  temProfissional: boolean;
  duracaoDoServicoMin: number | null;
}): "atender" | "manter" | "descartar" {
  if (estado.carregandoLoja) return "manter";
  const { slot, duracaoDoServicoMin } = estado;
  const pronto =
    !!slot &&
    estado.temProfissional &&
    duracaoDoServicoMin !== null &&
    // o horário montado tem a duração do serviço atual (o servidor recusa outro fim)
    slot.end.getTime() - slot.start.getTime() === duracaoDoServicoMin * 60_000;
  return pronto ? "atender" : "descartar";
}

/**
 * A data escolhida caiu num dia que (agora) está fechado? Vale também quando
 * a lista de dias fechados chega DEPOIS da restauração do rascunho: aí a data
 * e o horário saem e a etapa volta à 3 (data e horário).
 */
export function dataEmDiaFechado(
  data: Date | null,
  diasFechados: readonly number[],
  datasAbertas: readonly string[] = [],
): boolean {
  return !!data && lojaNaoAbre(data, diasFechados, datasAbertas);
}

/** A etapa depois de descartar a data: nunca adiante da 3 (data e horário). */
export function etapaSemData<T extends number>(atual: T): T | 3 {
  return atual > 3 ? 3 : atual;
}
