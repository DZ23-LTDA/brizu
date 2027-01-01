import { formatarCnpj } from "@/lib/comum/cnpj";
import type { CupomDoPdf } from "@/lib/comum/cupom-pdf";
import { formatCents } from "@/lib/comum/format";
import { NAO_E_NOTA_FISCAL } from "@/lib/comum/nota-fiscal";
import { valorDaComanda } from "@/lib/financeiro/comanda-valores";
import { rotuloMetodoPagamento } from "@/lib/financeiro/metodo-pagamento";
import type { TextoDoRamo } from "@/lib/loja/ramos";

export type ComandaDoRecibo = {
  id: string;
  agendamentoId: string | null;
  fechadaEm: string | null;
  cliente: string | null;
  profissional: string | null;
  itens: ReadonlyArray<{
    nome: string;
    quantidade: number;
    totalCentavos: number;
    /** o preço de cada, quando há mais de um */
    unitarioCentavos?: number;
  }>;
  /** já líquido do desconto (comandas.total_cents, R27) */
  totalCentavos: number;
  descontoCentavos: number;
  pagoOnlineCentavos: number;
  /** a forma do que foi pago no local */
  forma: string | null;
  /** o pago no local por forma (003465); sem ela, vale `forma` */
  formas?: ReadonlyArray<FormaPaga>;
  /** do profissional (003483): fora do subtotal e do total do serviço */
  gorjetas?: ReadonlyArray<GorjetaPaga>;
};

export type GorjetaPaga = { nome: string; centavos: number; forma: string; devolvida: boolean };

export const NOTA_DA_GORJETA = "A gorjeta não faz parte do valor do serviço.";

export type FormaPaga = { forma: string; centavos: number };

export type LinhaDoRecibo = {
  rotulo: string;
  centavos: number;
  destaque?: boolean;
  /** dinheiro que sai da conta: aparece com sinal e é lido como "menos" */
  menos?: boolean;
  gorjeta?: boolean;
};

/** "12× R$ 4,00" abaixo do item; vazio quando há um só ou o preço de cada não veio. */
export function precoDeCada(i: ComandaDoRecibo["itens"][number]): string | null {
  return i.quantidade > 1 && i.unitarioCentavos !== undefined
    ? `${i.quantidade}× ${formatCents(i.unitarioCentavos)}`
    : null;
}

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
    linhas.push({ rotulo: "Desconto", centavos: c.descontoCentavos, menos: true });
  }
  linhas.push({ rotulo: "Total", centavos: c.totalCentavos, destaque: true });
  if (c.pagoOnlineCentavos > 0) {
    linhas.push({ rotulo: "Pago pela internet", centavos: c.pagoOnlineCentavos });
  }
  const noLocal = c.totalCentavos - c.pagoOnlineCentavos;
  if (noLocal > 0) {
    // a divisão só aparece quando fecha com o que foi pago no local: recibo não inventa conta
    if (c.formas?.length && c.formas.reduce((n, f) => n + f.centavos, 0) === noLocal) {
      for (const f of c.formas) {
        linhas.push({
          rotulo: `Pago no local (${rotuloMetodoPagamento(f.forma)})`,
          centavos: f.centavos,
        });
      }
    } else {
      // "varias" é marca do banco, nunca texto de tela
      linhas.push({
        rotulo:
          c.forma === "varias"
            ? "Pago no local"
            : `Pago no local (${rotuloMetodoPagamento(c.forma)})`,
        centavos: noLocal,
      });
    }
  }
  for (const d of agora.devolucoes) {
    if (d.desfeitaEm) continue;
    linhas.push({
      rotulo: `Devolvido no local (${rotuloMetodoPagamento(d.forma)})`,
      centavos: d.centavos,
      menos: true,
    });
  }
  if (agora.estornado > 0) {
    linhas.push({ rotulo: "Estornado pela internet", centavos: agora.estornado, menos: true });
  }
  if (agora.emAndamento > 0) {
    linhas.push({ rotulo: "Devolução pela internet pedida", centavos: agora.emAndamento });
  }
  for (const g of c.gorjetas ?? []) {
    linhas.push({
      rotulo: `Gorjeta para ${g.nome} (${rotuloMetodoPagamento(g.forma)})`,
      centavos: g.centavos,
      gorjeta: true,
    });
    if (g.devolvida) {
      linhas.push({
        rotulo: `Gorjeta devolvida (${g.nome})`,
        centavos: g.centavos,
        gorjeta: true,
        menos: true,
      });
    }
  }
  return linhas;
}

type ReciboEscrito = {
  estabelecimento: string;
  razaoSocial?: string | null;
  cnpj?: string | null;
  comanda: ComandaDoRecibo;
  linhas: LinhaDoRecibo[];
  fechamento: string | null;
  emissao: string;
  doRamo: TextoDoRamo;
};

/** O mesmo recibo para o arquivo PDF; o aviso fiscal é o escritor que põe. */
export function cupomDoRecibo(r: ReciboEscrito): CupomDoPdf {
  const c = r.comanda;
  return {
    estabelecimento: r.estabelecimento,
    dadosDoEstabelecimento: [
      r.razaoSocial ? `Razão social: ${r.razaoSocial}` : null,
      r.cnpj ? `CNPJ: ${formatarCnpj(r.cnpj)}` : null,
    ].filter((l) => l !== null),
    titulo: "Recibo",
    dados: [
      `Comanda #${c.id.slice(0, 8)}${r.fechamento ? `, fechada em ${r.fechamento}` : ""}`,
      c.cliente ? r.doRamo`Cliente: ${c.cliente}` : null,
      c.profissional ? `Atendimento com ${c.profissional}` : null,
    ].filter((l) => l !== null),
    itens: c.itens.map((i) => ({
      descricao: i.nome,
      quantidade: i.quantidade,
      unitario:
        i.quantidade > 1 && i.unitarioCentavos !== undefined
          ? formatCents(i.unitarioCentavos)
          : undefined,
      total: formatCents(i.totalCentavos),
    })),
    totais: r.linhas.map((l) => ({
      rotulo: l.rotulo,
      valor: `${l.menos ? "- " : ""}${formatCents(l.centavos)}`,
      destaque: l.destaque,
    })),
    notas: r.linhas.some((l) => l.gorjeta) ? [NOTA_DA_GORJETA] : [],
    emissao: r.emissao,
  };
}

/** O mesmo recibo em texto, para mandar ao cliente. */
export function textoDoRecibo(r: ReciboEscrito): string {
  const c = r.comanda;
  return [
    r.estabelecimento,
    r.razaoSocial ? `Razão social: ${r.razaoSocial}` : null,
    r.cnpj ? `CNPJ: ${formatarCnpj(r.cnpj)}` : null,
    `Comanda #${c.id.slice(0, 8)}${r.fechamento ? `, fechada em ${r.fechamento}` : ""}`,
    c.cliente ? r.doRamo`Cliente: ${c.cliente}` : null,
    c.profissional ? `Atendimento com ${c.profissional}` : null,
    "",
    ...c.itens.map((i) => {
      const cada = precoDeCada(i);
      return `${i.quantidade}× ${i.nome}: ${formatCents(i.totalCentavos)}${cada ? ` (${cada})` : ""}`;
    }),
    "",
    ...r.linhas.map((l) => `${l.rotulo}: ${l.menos ? "- " : ""}${formatCents(l.centavos)}`),
    r.linhas.some((l) => l.gorjeta) ? NOTA_DA_GORJETA : null,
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
  itens: ReadonlyArray<{
    name: string;
    quantity: number;
    total_cents: number;
    unit_price_cents?: number;
  }>,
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
      unitarioCentavos: i.unit_price_cents,
    })),
    totalCentavos: valorDaComanda(comanda),
    descontoCentavos: comanda.discount_cents,
    pagoOnlineCentavos: comanda.pago_online_cents,
    forma: comanda.payment_method,
  };
}
