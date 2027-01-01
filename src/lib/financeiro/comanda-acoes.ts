/**
 * Mensagens das ações da tela de comandas (PLANO-BRIZU R28).
 *
 * Abrir, cancelar e remover item passam pelas RPCs SECURITY DEFINER
 * (dz23_open_comanda, brizu_abrir_comanda_do_atendimento, dz23_cancel_comanda, dz23_remove_comanda_item): o papel
 * `authenticated` não tem INSERT/UPDATE/DELETE direto nessas tabelas, e a tela
 * antiga mostrava o erro cru do banco em inglês ("permission denied for table
 * comandas"). Aqui as recusas viram frases em português, e o erro técnico vai
 * só para o log.
 */

import { mensagemDeErroParaTela } from "@/lib/comum/mensagem-de-erro";

type AcaoDeComanda = "abrir" | "cancelar" | "remover_item" | "incluir_item";

const VERBO: Record<AcaoDeComanda, string> = {
  abrir: "abrir a comanda",
  cancelar: "cancelar a comanda",
  remover_item: "remover o item",
  incluir_item: "incluir o item",
};

/** Motivos de recusa que as RPCs devolvem em `reason` (ok = false). */
const MOTIVOS: Record<string, string> = {
  comanda_nao_encontrada: "Esta comanda não foi encontrada. A lista foi atualizada.",
  comanda_nao_esta_aberta: "Esta comanda já não estava aberta. A lista foi atualizada.",
  atendimento_nao_encontrado: "Este atendimento não foi encontrado. Atualize a tela.",
  atendimento_sem_cobranca:
    "Este atendimento foi cancelado ou marcado como falta, e não abre comanda.",
  preco_a_confirmar:
    "Este atendimento ainda não tem o valor final. Na agenda, toque em Abrir comanda no atendimento para fixar o valor.",
  item_nao_encontrado: "Este item já não estava na comanda. A lista foi atualizada.",
};

/** Frase para uma recusa com `reason` conhecida (ou a genérica da ação). */
export function mensagemDoMotivo(acao: AcaoDeComanda, motivo: string | null | undefined): string {
  // só os motivos próprios do mapa (nunca "constructor", "__proto__"...)
  if (motivo && Object.hasOwn(MOTIVOS, motivo)) return MOTIVOS[motivo]!;
  return `Não foi possível ${VERBO[acao]}. Tente de novo.`;
}

/**
 * Frase para um erro da chamada (rede, banco, permissão). 42501 = sem
 * permissão para a ação nesta loja; o resto é falha técnica.
 */
export function mensagemDoErro(
  acao: AcaoDeComanda,
  erro: { code?: string | null; message?: string | null } | null | undefined,
): string {
  // loja em modo somente leitura: as RPCs dizem 'shop_is_read_only'; não é falta de permissão da
  // pessoa. O texto é o único do modo de leitura (o tradutor de mensagem-de-erro, decidido em 15/12)
  if (/shop_is_read_only/.test(erro?.message ?? "")) return mensagemDeErroParaTela(erro);
  // incluir item é INSERT direto: a RLS recusa (42501) tanto quem não é da equipe
  // quanto a loja somente leitura (dz23_write_gate), sem dizer qual
  if (erro?.code === "42501" && acao === "incluir_item")
    return "Não foi possível incluir o item: sem permissão neste estabelecimento ou o estabelecimento está em modo somente leitura.";
  if (erro?.code === "42501")
    return `Você não tem permissão para ${VERBO[acao]} neste estabelecimento.`;
  // incluir item numa comanda que fechou nesse meio-tempo: o gatilho de comanda
  // aberta recusa antes da política ("comanda is not open")
  if (/comanda is not open/i.test(erro?.message ?? "")) return MOTIVOS.comanda_nao_esta_aberta!;
  return `Não foi possível ${VERBO[acao]} agora. Verifique a conexão e tente de novo.`;
}
