import { formatarCnpj } from "@/lib/comum/cnpj";
import { formatCents } from "@/lib/comum/format";
import { NAO_E_NOTA_FISCAL } from "@/lib/comum/nota-fiscal";
import { valorDaComanda } from "@/lib/financeiro/comanda-valores";
import { rotuloMetodoPagamento } from "@/lib/financeiro/metodo-pagamento";

export type ComandaDoRecibo = {
  id: string;
  agendamentoId: string | null;
  fechadaEm: string | null;
  cliente: string | null;
  profissional: string | null;
  itens: ReadonlyArray<{ nome: string; quantidade: number; totalCentavos: number }>;
  /** já líquido do desconto (comandas.total_cents, R27) */
  totalCentavos: number;
  descontoCentavos: number;
  pagoOnlineCentavos: number;
  /** a forma do que foi pago no local */
  forma: string | null;
};

export type LinhaDoRecibo = { rotulo: string; centavos: number; destaque?: boolean };

type DevolvidoAgora = {
  devolucoes: ReadonlyArray<{ centavos: number; forma: string; desfeitaEm: string | null }>;
  /** estornado pela internet */
  estornado: number;
  /** estorno pedido e ainda sem resposta */
  emAndamento: number;
};

/** As somas do recibo: subtotal, desconto, total, como foi pago e o que já voltou. */
export function linhasDoRecibo(c: ComandaDoRecibo, agora: DevolvidoAgora): LinhaDoRecibo[] {
  const linhas: LinhaDoRecibo[] = [];
  if (c.descontoCentavos > 0) {
    linhas.push({ rotulo: "Subtotal", centavos: c.totalCentavos + c.descontoCentavos });
    linhas.push({ rotulo: "Desconto", centavos: c.descontoCentavos });
  }
  linhas.push({ rotulo: "Total", centavos: c.totalCentavos, destaque: true });
  if (c.pagoOnlineCentavos > 0) {
    linhas.push({ rotulo: "Pago pela internet", centavos: c.pagoOnlineCentavos });
  }
  const noLocal = c.totalCentavos - c.pagoOnlineCentavos;
  if (noLocal > 0) {
    linhas.push({
      rotulo: `Pago no local (${rotuloMetodoPagamento(c.forma)})`,
      centavos: noLocal,
    });
  }
  for (const d of agora.devolucoes) {
    if (d.desfeitaEm) continue;
    linhas.push({
      rotulo: `Devolvido no local (${rotuloMetodoPagamento(d.forma)})`,
      centavos: d.centavos,
    });
  }
  if (agora.estornado > 0) {
    linhas.push({ rotulo: "Estornado pela internet", centavos: agora.estornado });
  }
  if (agora.emAndamento > 0) {
    linhas.push({ rotulo: "Devolução pela internet pedida", centavos: agora.emAndamento });
  }
  return linhas;
}

/** O mesmo recibo em texto, para mandar ao cliente. */
export function textoDoRecibo(r: {
  estabelecimento: string;
  razaoSocial?: string | null;
  cnpj?: string | null;
  comanda: ComandaDoRecibo;
  linhas: LinhaDoRecibo[];
  fechamento: string | null;
  emissao: string;
}): string {
  const c = r.comanda;
  return [
    r.estabelecimento,
    r.razaoSocial ? `Razão social: ${r.razaoSocial}` : null,
    r.cnpj ? `CNPJ: ${formatarCnpj(r.cnpj)}` : null,
    `Comanda #${c.id.slice(0, 8)}${r.fechamento ? `, fechada em ${r.fechamento}` : ""}`,
    c.cliente ? `Cliente: ${c.cliente}` : null,
    c.profissional ? `Atendimento com ${c.profissional}` : null,
    "",
    ...c.itens.map((i) => `${i.quantidade}× ${i.nome}: ${formatCents(i.totalCentavos)}`),
    "",
    ...r.linhas.map((l) => `${l.rotulo}: ${formatCents(l.centavos)}`),
    "",
    `${r.emissao}. ${NAO_E_NOTA_FISCAL}`,
  ]
    .filter((l) => l !== null)
    .join("\n");
}

/** A comanda como a tela a lê, no formato do recibo. `total_cents` já é o líquido (R27). */
export function comandaDoRecibo(
  comanda: {
    id: string;
    appointment_id: string | null;
    closed_at: string | null;
    total_cents: number;
    discount_cents: number;
    pago_online_cents: number;
    payment_method: string | null;
    client?: { name: string } | null;
    professional?: { name: string } | null;
  },
  itens: ReadonlyArray<{ name: string; quantity: number; total_cents: number }>,
): ComandaDoRecibo {
  return {
    id: comanda.id,
    agendamentoId: comanda.appointment_id,
    fechadaEm: comanda.closed_at,
    cliente: comanda.client?.name ?? null,
    profissional: comanda.professional?.name ?? null,
    itens: itens.map((i) => ({
      nome: i.name,
      quantidade: i.quantity,
      totalCentavos: i.total_cents,
    })),
    totalCentavos: valorDaComanda(comanda),
    descontoCentavos: comanda.discount_cents,
    pagoOnlineCentavos: comanda.pago_online_cents,
    forma: comanda.payment_method,
  };
}
