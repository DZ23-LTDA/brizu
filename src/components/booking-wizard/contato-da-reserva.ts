/**
 * D1 (R61): o contato de quem acabou de reservar, para "Fazer novo agendamento" não pedir
 * tudo de novo. Fica só na memória da página (estado do React): nada no endereço, nada
 * guardado no aparelho.
 */
import type { DadosDigitados } from "./BookingWizardSteps";

/** O contato da reserva: nome, telefone e e-mail. */
export type ContatoDaReserva = Pick<DadosDigitados, "name" | "phone" | "email">;

/** O contato guardado, com o estabelecimento e a conta (ou visitante) em que a reserva saiu. */
export type ContatoGuardado = {
  contato: ContatoDaReserva;
  lojaId: string;
  usuarioId: string | null;
};

/**
 * D1: os dados que o novo agendamento abre. Só depois do "Fazer novo agendamento", só
 * no mesmo estabelecimento e com a mesma conta (ou o mesmo visitante): trocou a loja ou
 * a pessoa logada, o contato anterior não aparece.
 */
export function dadosDoNovoAgendamento(
  guardado: ContatoGuardado | null,
  agora: { novoDepoisDaReserva: boolean; lojaId: string | null; usuarioId: string | null },
): DadosDigitados | null {
  if (!guardado || !agora.novoDepoisDaReserva) return null;
  if (guardado.lojaId !== agora.lojaId || guardado.usuarioId !== agora.usuarioId) return null;
  return { ...guardado.contato, perguntarParaQuem: true };
}
