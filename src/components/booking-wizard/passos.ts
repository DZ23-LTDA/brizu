import type { Step } from "./types";

/** Quantos passos o cliente conta até agendar (a confirmação é o fim, não um passo). */
export const TOTAL_DE_PASSOS = 4;

/**
 * Passo mostrado ao cliente. Data e horário são a mesma tela (a 4 interna não
 * aparece); o resumo (5) e os dados (6) são o último passo, a confirmação. A tela
 * de agendamento feito é outra, sem contador.
 */
export function passoVisivel(step: Step): number {
  const PASSO_DA_ETAPA: Record<Step, number> = { 1: 1, 2: 2, 3: 3, 4: 3, 5: 4, 6: 4 };
  return PASSO_DA_ETAPA[step];
}

/** "Passo 2 de 4". */
export function textoDoPasso(step: Step): string {
  return `Passo ${passoVisivel(step)} de ${TOTAL_DE_PASSOS}`;
}

/**
 * Botão de envio com o que a pessoa vai pagar: o valor on-line quando a loja cobra
 * agora, senão o preço do serviço (pago no balcão). Enquanto a previsão da cobrança
 * não é conhecida (consultando ou falhou), sem valor: o preço do serviço não é o
 * total se a loja cobrar on-line. Recebe os valores já formatados para este módulo
 * não puxar código de pagamento para a rota.
 */
export function rotuloDoEnvio(opcoes: {
  previsaoConhecida: boolean;
  cobrancaOnline: string | null;
  precoDoServico: string;
}): string {
  if (!opcoes.previsaoConhecida) return "Finalizar Agendamento";
  return opcoes.cobrancaOnline !== null
    ? `Agendar e pagar · ${opcoes.cobrancaOnline}`
    : `Finalizar Agendamento · ${opcoes.precoDoServico} no local`;
}
