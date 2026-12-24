/** O horário da conta do cliente como compromisso de calendário. */
import type { Compromisso } from "@/lib/agenda/expediente/calendario";
import { DEFAULT_TZ } from "@/lib/comum/datetime";
import { formatDateBR, formatTimeBR } from "@/lib/comum/format";

export type HorarioDoCliente = {
  id: string;
  starts_at: string;
  ends_at: string | null;
  client_confirmed_at: string | null;
  servico: string | null;
  profissional: string | null;
  loja: string | null;
};

export function compromissoDaConta(h: HorarioDoCliente, local: string): Compromisso | null {
  const inicio = new Date(h.starts_at);
  const fim = h.ends_at ? new Date(h.ends_at) : null;
  if (Number.isNaN(inicio.getTime()) || !fim || Number.isNaN(fim.getTime()) || fim <= inicio) {
    return null;
  }
  const servico = h.servico ?? "Atendimento";
  const com = h.profissional ? ` com ${h.profissional}` : "";
  return {
    id: h.id,
    titulo: `${servico}${com}${h.loja ? ` — ${h.loja}` : ""}`,
    inicio,
    fim,
    local,
    detalhes: `${servico}${com}, ${formatDateBR(h.starts_at)} às ${formatTimeBR(h.starts_at)}. Agendado pelo Brizu.`,
    fuso: DEFAULT_TZ,
  };
}
