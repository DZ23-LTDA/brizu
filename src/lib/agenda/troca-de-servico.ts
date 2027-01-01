/**
 * Trocar só o serviço de um atendimento (brizu_trocar_servico, migração 20261124003549). Quem decide é o banco; aqui, a frase
 * de cada resposta.
 */
import type { TrocaDeValor } from "@/lib/agenda/troca-de-valor";
import { mensagemDoMover } from "@/lib/agenda-acoes";
import { formatMoney } from "@/lib/comum/format";

/** Valores em reais. */
export type RespostaDaTroca =
  | {
      ok: true;
      idempotente: boolean;
      coberto?: boolean;
      pago?: number;
      /** nulo quando o clube cobre ou o valor ainda não foi definido */
      falta?: number | null;
      conferir_clube?: boolean;
    }
  | {
      ok: false;
      code: string;
      minutos?: number;
      ate?: string;
      pago?: number;
      troca?: TrocaDeValor;
    };

const pagouMais = (pago: number) =>
  `O cliente já pagou ${formatMoney(pago)}, mais do que o serviço novo. Cancele e devolva, ou escolha outro serviço.`;
const pagoSemValor = (pago: number) =>
  `O cliente já pagou ${formatMoney(pago)}, e este serviço ainda não tem valor definido. Mantenha o valor atual ou escolha outro serviço.`;

/** O valor novo não cobre o que já foi pago: o banco recusaria. Nulo quando pode usar. */
export function recusaDoValorNovo(t: TrocaDeValor): string | null {
  if (t.pago <= t.valor_novo) return null;
  return t.tipo_novo === "fixo" ? pagouMais(t.pago) : pagoSemValor(t.pago);
}

const RECUSA: Record<string, string> = {
  PAGAMENTO_EM_ANDAMENTO: "Há um pagamento em andamento. Espere ele terminar e tente de novo.",
  DEVOLUCAO_ABERTA: "Há uma devolução em andamento. Espere ela terminar e tente de novo.",
  CONTESTACAO_ABERTA:
    "O cliente contestou o pagamento deste atendimento. O serviço não pode ser trocado.",
  COMANDA_FECHADA: "A comanda já foi fechada. O serviço não pode mais ser trocado.",
  COMANDA_ALTERADA: "O serviço foi mudado direto na comanda. Acerte o item na comanda.",
  SESSAO_DE_PACOTE:
    "Este atendimento usa uma sessão de pacote. Devolva a sessão antes de trocar o serviço.",
  PREMIO_RESGATADO: "Este atendimento usa um prêmio da fidelidade. O serviço não pode ser trocado.",
  SERVICO_INVALIDO: "Este serviço não está mais disponível.",
  PROFISSIONAL_NAO_ATENDE: "Esse profissional não faz mais este serviço.",
  AGENDA_MEXIDA: "O atendimento mudou enquanto você escolhia. Confira e tente de novo.",
  JA_TROCADO: "O atendimento mudou enquanto você escolhia. Confira e tente de novo.",
  ESTADO_INVALIDO: "Este atendimento já foi encerrado. O serviço não pode ser trocado.",
  NAO_ENCONTRADO:
    "Esse atendimento não é mais deste estabelecimento, ou você não pode mudar o serviço dele.",
};
// a mesma frase de mover o atendimento
const COMO_NO_MOVER = [
  "HORARIO_RESERVADO_PAGAMENTO",
  "LOJA_SOMENTE_LEITURA",
  "OUTRA_PESSOA_MUDOU",
  "SEM_SESSAO",
];

export function mensagemDaTrocaDeServico(
  r: Extract<RespostaDaTroca, { ok: false }>,
  fuso: string,
): string {
  if (r.code === "PAGO_MAIOR") return pagouMais(r.pago ?? 0);
  if (r.code === "PAGO_SEM_VALOR") return pagoSemValor(r.pago ?? 0);
  if (r.minutos && (r.code === "HORARIO_OCUPADO" || r.code === "BLOQUEADO")) {
    return `O serviço novo leva ${r.minutos} minutos e não cabe antes do próximo horário.`;
  }
  if (COMO_NO_MOVER.includes(r.code)) return mensagemDoMover(r.code, fuso, r.ate);
  return RECUSA[r.code] ?? "Não foi possível trocar o serviço.";
}

/** O que dizer depois de trocar: a frase principal e o que ainda pede atenção. */
export function avisoDaTroca(
  r: Extract<RespostaDaTroca, { ok: true }>,
  servico: string,
): { titulo: string; detalhe?: string } {
  const partes: string[] = [];
  if (r.pago && typeof r.falta === "number") {
    partes.push(
      `Já pagos: ${formatMoney(r.pago)}. ${
        r.falta > 0
          ? `Falta receber ${formatMoney(r.falta)} no atendimento.`
          : "Não falta receber nada."
      }`,
    );
  }
  if (r.conferir_clube) {
    partes.push("Há outro serviço nesta comanda. Confira se o clube foi aplicado.");
  }
  return {
    titulo: `Serviço trocado para ${servico}${r.coberto ? ", incluído no clube" : ""}.`,
    detalhe: partes.join(" ") || undefined,
  };
}
