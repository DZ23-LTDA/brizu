/**
 * O repasse que sai por contestação perdida e o que volta (20261124003396): a reserva vem do banco, a Stripe é procurada
 * antes de ser chamada, e só a resposta dela confirma. A Stripe é simulada: não há chave de teste.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

type Chamada = { nome: string; args: Record<string, unknown> };
const estado = vi.hoisted(() => ({
  rpcs: [] as Array<{ nome: string; args: Record<string, unknown> }>,
  respostas: {} as Record<string, (args: Record<string, unknown>) => unknown>,
  alertas: [] as Array<{ id: string; motivo: string; dados: Record<string, unknown> }>,
}));
vi.mock("@/integrations/supabase/client.server", () => ({
  supabaseAdmin: {
    rpc: async (nome: string, args: Record<string, unknown>) => {
      estado.rpcs.push({ nome, args });
      const r = estado.respostas[nome]?.(args);
      return r instanceof Error ? { data: null, error: r } : { data: r ?? null, error: null };
    },
  },
}));
vi.mock("@/lib/financeiro/cobranca-cliente-webhook.server", () => ({
  alertar: vi.fn(async (e: { id: string }, motivo: string, dados: Record<string, unknown>) => {
    estado.alertas.push({ id: e.id, motivo, dados });
  }),
}));
vi.mock("@/lib/infra/logger", () => ({
  logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() },
}));

import { acertarRepasses } from "@/lib/financeiro/repasse.server";

const TIRAR = {
  repasse_id: "rep-1",
  tipo: "tirar",
  bruto_cents: 10000,
  recusas: 0,
  payment_intent: "pi_1",
  destino: "acct_loja",
  taxa_cents: 500,
  contestacao: "dp_1",
  estorno: null,
};
const DEVOLVER = { ...TIRAR, repasse_id: "rep-2", tipo: "devolver" };

const recusa = (code?: string) =>
  Object.assign(new Error("recusado"), {
    type: "StripeInvalidRequestError",
    statusCode: 400,
    code,
  });

function stripeFalso(
  o: {
    transferencia?: Record<string, unknown> | null;
    reversoes?: Array<Record<string, unknown>>;
    transferencias?: Array<Record<string, unknown>>;
    taxaDevolvida?: number;
    erro?: Error;
    saldo?: { available: number; pending: number } | Error;
  } = {},
) {
  const feitas: Array<{ o: string; args: unknown[] }> = [];
  const lista = (itens: Array<Record<string, unknown>>) => ({
    async *[Symbol.asyncIterator]() {
      yield* itens;
    },
  });
  const criar = (nome: string, id: string) =>
    vi.fn(async (...args: unknown[]) => {
      feitas.push({ o: nome, args });
      if (o.erro) throw o.erro;
      const corpo = args.find((a) => typeof a === "object" && a && "amount" in a) as {
        amount: number;
      };
      return { id, amount: corpo.amount };
    });
  const stripe = {
    paymentIntents: {
      retrieve: vi.fn(async () => ({
        latest_charge: {
          transfer:
            o.transferencia === undefined
              ? { id: "tr_1", amount: 10000, amount_reversed: 0 }
              : o.transferencia,
          application_fee: { id: "fee_1", amount_refunded: o.taxaDevolvida ?? 0 },
        },
      })),
    },
    transfers: {
      listReversals: vi.fn(() => lista(o.reversoes ?? [])),
      list: vi.fn(() => lista(o.transferencias ?? [])),
      createReversal: criar("reversao", "trr_1"),
      create: criar("transferencia", "tr_volta"),
    },
    balance: {
      retrieve: vi.fn(async (...args: unknown[]) => {
        feitas.push({ o: "saldo", args });
        if (o.saldo instanceof Error) throw o.saldo;
        const s = o.saldo ?? { available: 0, pending: 0 };
        return {
          available: [
            { currency: "brl", amount: s.available },
            { currency: "usd", amount: -999 },
          ],
          pending: [{ currency: "brl", amount: s.pending }],
        };
      }),
    },
  };
  return { stripe: stripe as never, feitas };
}

const chamadas = (nome: string): Chamada["args"][] =>
  estado.rpcs.filter((r) => r.nome === nome).map((r) => r.args);
const sempre = async () => true;

beforeEach(() => {
  estado.rpcs = [];
  estado.alertas = [];
  estado.respostas = {
    brizu_repasses_a_fazer: () => [TIRAR],
    brizu_repasse_vai_sair: () => true,
    brizu_repasse_feito: () => true,
  };
});

describe("contestação perdida: tirar do repasse", () => {
  it("reverte o valor contestado com a taxa junto, marcado, e confirma com o que a Stripe respondeu", async () => {
    const { stripe, feitas } = stripeFalso();
    const r = await acertarRepasses(stripe, sempre);
    expect(feitas).toEqual([
      {
        o: "reversao",
        args: [
          "tr_1",
          { amount: 10000, refund_application_fee: true, metadata: { brizu_repasse: "rep-1" } },
          { idempotencyKey: "brizu_repasse_rep-1_0" },
        ],
      },
    ]);
    expect(chamadas("brizu_repasse_feito")).toEqual([
      { _repasse_id: "rep-1", _stripe_id: "trr_1", _bruto_cents: 10000, _taxa_cents: null },
    ]);
    expect(r).toEqual({ feitos: 1, falhas: 0 });
    expect(estado.alertas).toEqual([]);
  });

  it("venda sem taxa: não pede para devolver a taxa que não existe", async () => {
    estado.respostas.brizu_repasses_a_fazer = () => [{ ...TIRAR, taxa_cents: 0 }];
    const { stripe, feitas } = stripeFalso();
    await acertarRepasses(stripe, sempre);
    expect(feitas[0]!.args[1]).toEqual({
      amount: 10000,
      metadata: { brizu_repasse: "rep-1" },
    });
  });

  it("o servidor caiu depois da Stripe: acha a reversão pela marca, só registra e não pede outra", async () => {
    const { stripe, feitas } = stripeFalso({
      reversoes: [
        { id: "trr_outra", amount: 300, metadata: {} },
        { id: "trr_ja", amount: 10000, metadata: { brizu_repasse: "rep-1" } },
      ],
    });
    await acertarRepasses(stripe, sempre);
    expect(feitas).toEqual([]);
    expect(chamadas("brizu_repasse_vai_sair")).toEqual([]);
    expect(chamadas("brizu_repasse_feito")[0]).toMatchObject({ _stripe_id: "trr_ja" });
  });

  it("o banco diz que não vale mais: a Stripe não é chamada", async () => {
    estado.respostas.brizu_repasse_vai_sair = () => false;
    const { stripe, feitas } = stripeFalso();
    const r = await acertarRepasses(stripe, sempre);
    expect(feitas).toEqual([]);
    expect(chamadas("brizu_repasse_feito")).toEqual([]);
    expect(r).toEqual({ feitos: 0, falhas: 0 });
  });

  it("a Stripe só tem parte a reverter: tira a parte e avisa uma pessoa", async () => {
    const { stripe, feitas } = stripeFalso({
      transferencia: { id: "tr_1", amount: 10000, amount_reversed: 7000 },
    });
    await acertarRepasses(stripe, sempre);
    expect(feitas[0]!.args[1]).toMatchObject({ amount: 3000 });
    expect(chamadas("brizu_repasse_feito")[0]).toMatchObject({ _bruto_cents: 3000 });
    expect(estado.alertas).toMatchObject([
      { id: "rep-1", motivo: "contestacao_alem_do_repasse", dados: { detalhe: { faltou: 7000 } } },
    ]);
  });

  it.each([
    ["já revertida por inteiro", { id: "tr_1", amount: 10000, amount_reversed: 10000 }],
    ["sem transferência", null],
  ])("nada a reverter (%s): fecha sem mexer no livro e avisa", async (_n, transferencia) => {
    const { stripe, feitas } = stripeFalso({ transferencia });
    await acertarRepasses(stripe, sempre);
    expect(feitas).toEqual([]);
    expect(chamadas("brizu_repasse_recusado")).toEqual([
      { _repasse_id: "rep-1", _motivo: "nada_a_reverter" },
    ]);
    expect(estado.alertas.map((a) => a.motivo)).toEqual(["contestacao_alem_do_repasse"]);
  });

  it.each([
    ["balance_insufficient", "sem_saldo"],
    [undefined, "recusado"],
  ])("recusa da Stripe (%s): anota %s, avisa e nada é confirmado", async (code, motivo) => {
    const { stripe } = stripeFalso({ erro: recusa(code) });
    const r = await acertarRepasses(stripe, sempre);
    expect(chamadas("brizu_repasse_recusado")).toEqual([{ _repasse_id: "rep-1", _motivo: motivo }]);
    expect(chamadas("brizu_repasse_feito")).toEqual([]);
    expect(estado.alertas.map((a) => a.motivo)).toEqual([`repasse_tirar_${motivo}`]);
    expect(r).toEqual({ feitos: 0, falhas: 1 });
  });

  it("depois de uma recusa a chave muda: a mesma repetiria a recusa por 24 horas", async () => {
    estado.respostas.brizu_repasses_a_fazer = () => [{ ...TIRAR, recusas: 2 }];
    const { stripe, feitas } = stripeFalso();
    await acertarRepasses(stripe, sempre);
    expect(feitas[0]!.args[2]).toEqual({ idempotencyKey: "brizu_repasse_rep-1_2" });
  });

  it("sem resposta da Stripe: não anota recusa, porque o dinheiro pode ter saído", async () => {
    const { stripe } = stripeFalso({ erro: new Error("ECONNRESET") });
    const r = await acertarRepasses(stripe, sempre);
    expect(chamadas("brizu_repasse_recusado")).toEqual([]);
    expect(chamadas("brizu_repasse_feito")).toEqual([]);
    expect(r).toEqual({ feitos: 0, falhas: 1 });
  });

  it("um que falha não impede o seguinte, e sem a trava nada mais sai", async () => {
    estado.respostas.brizu_repasses_a_fazer = () => [TIRAR, { ...TIRAR, repasse_id: "rep-9" }];
    estado.respostas.brizu_repasse_vai_sair = (a) =>
      a._repasse_id === "rep-1" ? new Error("lock timeout") : true;
    const um = stripeFalso();
    expect(await acertarRepasses(um.stripe, sempre)).toEqual({ feitos: 1, falhas: 1 });
    const dois = stripeFalso();
    await acertarRepasses(dois.stripe, async () => false);
    expect(dois.feitas).toEqual([]);
  });
});

describe("devolver ao estabelecimento", () => {
  beforeEach(() => {
    estado.respostas.brizu_repasses_a_fazer = () => [DEVOLVER];
  });

  it("manda de volta o líquido, já que a taxa ele recebeu junto na saída", async () => {
    const { stripe, feitas } = stripeFalso();
    await acertarRepasses(stripe, sempre);
    expect(feitas).toEqual([
      {
        o: "transferencia",
        args: [
          {
            amount: 9500,
            currency: "brl",
            destination: "acct_loja",
            transfer_group: "brizu_repasse_rep-2",
            metadata: { brizu_repasse: "rep-2" },
          },
          { idempotencyKey: "brizu_repasse_rep-2_0" },
        ],
      },
    ]);
    expect(chamadas("brizu_repasse_feito")).toEqual([
      { _repasse_id: "rep-2", _stripe_id: "tr_volta", _bruto_cents: 10000, _taxa_cents: 500 },
    ]);
  });

  it("repetido: acha a transferência pelo grupo e não manda outra", async () => {
    const { stripe, feitas } = stripeFalso({
      transferencias: [{ id: "tr_ja", amount: 9500, metadata: { brizu_repasse: "rep-2" } }],
    });
    await acertarRepasses(stripe, sempre);
    expect(feitas).toEqual([]);
    expect(chamadas("brizu_repasse_feito")).toEqual([
      { _repasse_id: "rep-2", _stripe_id: "tr_ja", _bruto_cents: 10000, _taxa_cents: 500 },
    ]);
  });

  it("estorno do painel que falhou, sem taxa devolvida: volta o valor inteiro", async () => {
    estado.respostas.brizu_repasses_a_fazer = () => [
      { ...DEVOLVER, taxa_cents: null, contestacao: null, estorno: "re_1" },
    ];
    const { stripe, feitas } = stripeFalso();
    await acertarRepasses(stripe, sempre);
    expect(feitas[0]!.args[0]).toMatchObject({ amount: 10000 });
  });

  it("estorno do painel com taxa devolvida: ninguém sabe quanto é dele, e uma pessoa confere", async () => {
    estado.respostas.brizu_repasses_a_fazer = () => [
      { ...DEVOLVER, taxa_cents: null, contestacao: null, estorno: "re_1" },
    ];
    const { stripe, feitas } = stripeFalso({ taxaDevolvida: 200 });
    await acertarRepasses(stripe, sempre);
    expect(feitas).toEqual([]);
    expect(chamadas("brizu_repasse_recusado")).toEqual([
      { _repasse_id: "rep-2", _motivo: "taxa_a_conferir" },
    ]);
    expect(estado.alertas.map((a) => a.motivo)).toEqual(["repasse_devolver_taxa_a_conferir"]);
  });

  it("plataforma sem saldo: fica a devolver, com aviso", async () => {
    const { stripe } = stripeFalso({ erro: recusa("balance_insufficient") });
    await acertarRepasses(stripe, sempre);
    expect(estado.alertas.map((a) => a.motivo)).toEqual(["repasse_devolver_sem_saldo"]);
  });
});

describe("saldo negativo e conversas", () => {
  beforeEach(() => {
    estado.respostas.brizu_repasses_a_fazer = () => [];
    estado.respostas.brizu_saldos_a_ler = () => [{ loja_id: "loja-1", conta: "acct_loja" }];
  });

  it.each([
    [-3000, 1000, 2000],
    [-3000, 5000, 0],
    [4000, 0, 0],
  ])("disponível %i e a receber %i, só em reais: negativo de %i", async (available, pending, n) => {
    const { stripe, feitas } = stripeFalso({ saldo: { available, pending } });
    await acertarRepasses(stripe, sempre);
    expect(feitas).toEqual([{ o: "saldo", args: [{}, { stripeAccount: "acct_loja" }] }]);
    expect(chamadas("brizu_gravar_saldo")).toEqual([{ _shop_id: "loja-1", _negativo_cents: n }]);
  });

  it("não conseguiu ler: grava que falhou, nunca zero", async () => {
    const { stripe } = stripeFalso({ saldo: new Error("fora do ar") });
    const r = await acertarRepasses(stripe, sempre);
    expect(chamadas("brizu_gravar_saldo")).toEqual([{ _shop_id: "loja-1", _negativo_cents: null }]);
    expect(r.falhas).toBe(1);
  });

  it("segura as conversas a cada passada e avisa, uma vez, a contestação sem ficha", async () => {
    estado.respostas.brizu_segurar_conversas_contestadas = () => ["dp_sem"];
    await acertarRepasses(stripeFalso().stripe, sempre);
    expect(estado.alertas).toMatchObject([{ id: "dp_sem", motivo: "contestacao_sem_ficha" }]);
  });
});
