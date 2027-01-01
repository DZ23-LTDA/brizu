import { formatarReais } from "@/lib/financeiro/pagamento-agendamento";

/** Pagamento online que não volta sozinho ao cliente. Os motivos vêm de private.brizu_a_devolver_na_saida. */
export type PagamentoPreso = {
  pagamentoId: string;
  loja: string;
  inicio: string;
  valorCents: number;
  motivo: "provedor" | "repasse" | "ja_falhou";
};

/** O que falta para a plataforma concluir um pedido de exclusão (20261124003521). */
export type OQueSegura = {
  prazo: string;
  vencido: boolean;
  horarios: number;
  aDevolverCents: number;
  presos: PagamentoPreso[];
};

export const COMO_DESTRAVAR: Record<PagamentoPreso["motivo"], string> = {
  provedor: "o Brizu não devolve por este meio de pagamento.",
  repasse:
    "o valor está sendo acertado com o estabelecimento. Espere o acerto terminar e tente de novo.",
  ja_falhou:
    "a devolução já foi tentada e não saiu. A dona ou a sócia decide em Hoje, no aviso de devoluções.",
};

export const horariosFuturos = (n: number) =>
  n === 1 ? "1 horário futuro" : `${n} horários futuros`;

/** Só o acerto em andamento segura depois do prazo: ele termina sozinho. O resto vira devolução pendente do estabelecimento. */
export const podeConcluir = (s: OQueSegura) =>
  s.horarios === 0 || (s.vencido && s.presos.every((p) => p.motivo !== "repasse"));

/** A parte da pergunta que diz o que a conclusão faz com os horários. */
export function avisoDeCancelamento(s: OQueSegura): string {
  if (s.horarios === 0) return "";
  const cancela = `Também cancela ${horariosFuturos(s.horarios)}`;
  const avisa = s.horarios === 1 ? "avisa o cliente" : "avisa os clientes";
  const volta = s.aDevolverCents - s.presos.reduce((soma, p) => soma + p.valorCents, 0);
  return volta > 0
    ? `${cancela}, ${avisa} e devolve ${formatarReais(volta)}. `
    : `${cancela} e ${avisa}. `;
}
