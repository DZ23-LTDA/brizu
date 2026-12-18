import type { Step } from "./types";

/**
 * Entrada de uma etapa: só CSS (tw-animate-css), leve e sem mexer no layout.
 * Desliga com "reduzir movimento". A lista de serviços não usa: ela já vem no HTML
 * do servidor e começar apagada atrasaria o que se vê primeiro.
 */
export const ENTRADA_DA_ETAPA =
  "motion-safe:animate-in motion-safe:fade-in-60 motion-safe:slide-in-from-bottom-1 motion-safe:duration-150";

/** O cartão do resumo, no topo; o título dos dados o aponta para o leitor de tela. */
export const ID_DO_RESUMO = "resumo-do-agendamento";

/** O botão "afunda" ao toque; parado para quem pediu menos movimento. */
export const TOQUE = "motion-safe:active:scale-[0.98]";

/**
 * Grade de horários: 4, 3 ou 2 colunas pelo espaço que há (celular estreito ou
 * texto ampliado), nunca mais que 4.
 */
export const GRADE_DE_HORARIOS =
  "grid gap-2 grid-cols-[repeat(auto-fill,minmax(max(min(4.25rem,calc(50%_-_0.25rem)),calc(25%_-_0.375rem)),1fr))]";

/** Quantos passos o cliente conta até agendar (a confirmação é o fim, não um passo). */
export const TOTAL_DE_PASSOS = 4;

/**
 * Passo mostrado ao cliente. Data e horário são a mesma tela (a 4 interna não
 * aparece); os dados (6) são o último passo, a confirmação. A tela de agendamento
 * feito é outra, sem contador. Com a etapa do profissional pulada (um só faz o
 * serviço), o que vem depois dela anda uma posição e o total cai junto.
 */
export function passoVisivel(step: Step, semEtapaDoProfissional = false): number {
  const PASSO_DA_ETAPA: Record<Step, number> = { 1: 1, 2: 2, 3: 3, 4: 3, 6: 4 };
  const passo = PASSO_DA_ETAPA[step];
  return semEtapaDoProfissional && passo > 2 ? passo - 1 : passo;
}

export function totalDePassos(semEtapaDoProfissional = false): number {
  return semEtapaDoProfissional ? TOTAL_DE_PASSOS - 1 : TOTAL_DE_PASSOS;
}

/** "Passo 2 de 4". */
export function textoDoPasso(step: Step, semEtapaDoProfissional = false): string {
  return `Passo ${passoVisivel(step, semEtapaDoProfissional)} de ${totalDePassos(semEtapaDoProfissional)}`;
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

/** Em que passo interno se escolhe cada um: a loja pode pedir o profissional antes (F27-6). */
export function posicoes(profissionalPrimeiro = false): { servico: 1 | 2; profissional: 1 | 2 } {
  return profissionalPrimeiro ? { servico: 2, profissional: 1 } : { servico: 1, profissional: 2 };
}

export type CampoDoResumo = "servico" | "profissional" | "data" | "horario";

/** Onde o "Trocar" do resumo leva e o que ele desfaz; o resto é mantido. */
export function planoDaTroca(
  campo: CampoDoResumo,
  opcoes: { semPreferencia: boolean; profissionalPrimeiro?: boolean },
): { etapa: Step; limparData: boolean; limparProfissional: boolean } {
  const { servico, profissional } = posicoes(opcoes.profissionalPrimeiro);
  return {
    etapa: campo === "servico" ? servico : campo === "profissional" ? profissional : 3,
    limparData: campo === "data",
    // com "sem preferência" o horário fixou um profissional: volta a valer qualquer um
    limparProfissional: campo === "horario" && opcoes.semPreferencia,
  };
}

/** Quais campos do resumo têm "Trocar": só o que já ficou para trás. */
export function camposTrocaveis(opcoes: {
  step: Step;
  temData: boolean;
  temHorario: boolean;
  quantosProfissionais: number;
  profissionalPrimeiro?: boolean;
}): CampoDoResumo[] {
  const { step } = opcoes;
  const { servico, profissional } = posicoes(opcoes.profissionalPrimeiro);
  const campos: CampoDoResumo[] = [];
  if (step > servico) campos.push("servico");
  // com um profissional só não há o que escolher
  if (step > profissional && opcoes.quantosProfissionais > 1) campos.push("profissional");
  // na tela de data e horário já existe o "Trocar data" junto dos horários
  if (step > 3 && opcoes.temData) campos.push("data");
  if (step > 3 && opcoes.temHorario) campos.push("horario");
  return campos;
}
