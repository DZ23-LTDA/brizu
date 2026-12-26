/** O horário da conta do cliente como compromisso de calendário. */
import type { Compromisso } from "@/lib/agenda/expediente/calendario";
import { fusoDaLojaParaCliente, quandoNaLoja } from "@/lib/cliente/fuso-da-loja";

export type HorarioDoCliente = {
  id: string;
  starts_at: string;
  ends_at: string | null;
  client_confirmed_at: string | null;
  /** estado do agendamento: "pending" vai ao calendário como "a confirmar" */
  status: string;
  servico: string | null;
  profissional: string | null;
  loja: string | null;
  /** shops.timezone; nulo quando a leitura da loja falhou */
  fuso: string | null;
};

export function compromissoDaConta(h: HorarioDoCliente, local: string): Compromisso | null {
  const inicio = new Date(h.starts_at);
  const fim = h.ends_at ? new Date(h.ends_at) : null;
  if (Number.isNaN(inicio.getTime()) || !fim || Number.isNaN(fim.getTime()) || fim <= inicio) {
    return null;
  }
  const fuso = fusoDaLojaParaCliente(h.fuso);
  const servico = h.servico ?? "Atendimento";
  const com = h.profissional ? ` com ${h.profissional}` : "";
  // pendente ainda pode cair: o evento sai "a confirmar" (STATUS:TENTATIVE no .ics e no título)
  const provisorio = h.status === "pending";
  const titulo = `${servico}${com}${h.loja ? ` — ${h.loja}` : ""}`;
  return {
    id: h.id,
    titulo: provisorio ? `A confirmar: ${titulo}` : titulo,
    provisorio,
    inicio,
    fim,
    local,
    detalhes: `${servico}${com}, ${quandoNaLoja(h.starts_at, h.fuso)}. Agendado pelo Brizu.`,
    fuso,
  };
}
