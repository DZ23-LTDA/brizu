/**
 * Varredura da cobrança do cliente final (plano B11, fatia 3): confirma o pago,
 * estorna o pago em agendamento cancelado, encerra a rodada que já não vale e
 * libera a reserva vencida — sempre falhando fechado, uma varredura por vez.
 *
 * A lista de trabalho (brizu_cobranca_pendencias) é reproduzida aqui com as
 * mesmas regras da função SQL, sobre as tabelas do mock.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { makeSupabaseMock } from "../setup/supabase-mock";

const estado = vi.hoisted(() => ({
  sb: null as null | ReturnType<typeof import("../setup/supabase-mock").makeSupabaseMock>,
  estornos: [] as Array<{ id: string; motivo: string }>,
  falhaEstorno: false,
  conciliacao: { conciliados: 0, falhas: 0 } as { conciliados: number; falhas: number },
  conciliacoes: 0,
  eventos: [] as Array<{ id: string; type: string }>,
  webhookSemEfeito: false,
  repasses: { feitos: 0, falhas: 0 },
  lidasAntesDoRepasse: [] as string[],
}));
vi.mock("@/lib/financeiro/repasse.server", () => ({
  acertarRepasses: vi.fn(async () => {
    estado.lidasAntesDoRepasse = estado
      .sb!.chamadasRpc.filter((c) => c.nome === "brizu_registrar_contestacao")
      .map((c) => (c.args as { _stripe_dispute_id: string })._stripe_dispute_id);
    return estado.repasses;
  }),
}));
vi.mock("@/lib/financeiro/cobranca-cliente-webhook.server", () => ({
  tratarEventoCobrancaCliente: vi.fn(
    async (evento: {
      id: string;
      type: string;
      data: { object: { client_reference_id?: string } };
    }) => {
      estado.eventos.push({ id: evento.id, type: evento.type });
      // simula o efeito do webhook na linha (ou nenhum, se semEfeito)
      if (!estado.webhookSemEfeito) {
        const linha = estado.sb!.tabelas.customer_payments!.find((l) => l.id === "p1");
        if (linha) linha.status = evento.type.endsWith("failed") ? "FAILED" : "PAID";
      }
      return true;
    },
  ),
}));
vi.mock("@/lib/infra/logger", () => ({
  logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() },
}));
vi.mock("@/integrations/supabase/client.server", () => ({
  get supabaseAdmin() {
    return estado.sb;
  },
}));
vi.mock("@/lib/financeiro/payments.server", async (original) => ({
  ...(await original<typeof import("@/lib/financeiro/payments.server")>()),
  estornarPagamentoCliente: vi.fn(async (id: string, _v: unknown, motivo: string) => {
    if (estado.falhaEstorno) throw new Error("REFUND_PROVIDER_UNAVAILABLE");
    estado.estornos.push({ id, motivo });
    return { status: "REFUND_PENDING" };
  }),
  conciliarEstornosAbertos: vi.fn(async () => {
    estado.conciliacoes++;
    return estado.conciliacao;
  }),
}));

import { varrerCobrancasDoCliente } from "@/lib/financeiro/cobranca-cliente-varredura.server";

const LOJA = "loja-1";
const AGORA = Date.parse("2026-11-27T12:00:00Z");
const iso = (ms: number) => new Date(ms).toISOString();
const DUAS_HORAS = 2 * 60 * 60 * 1000;

const CONTA = {
  shop_id: LOJA,
  stripe_connected_account_id: "acct_loja",
  stripe_status: "ACTIVE",
  card_enabled: true,
  pix_enabled: true,
  policy_type: "FULL",
  deposit_type: null,
  deposit_value: null,
};

function agendamento(extra: Record<string, unknown> = {}) {
  return {
    id: "ag-1",
    shop_id: LOJA,
    status: "pending",
    price: 100,
    payment_hold_until: iso(AGORA + 10 * 60_000),
    ...extra,
  };
}

function rodada(extra: Record<string, unknown> = {}) {
  return {
    id: "p1",
    shop_id: LOJA,
    appointment_id: "ag-1",
    status: "PENDING",
    provider: "STRIPE",
    idempotency_key: "agendamento:ag-1:1",
    provider_checkout_url: "https://checkout.stripe.test/s",
    provider_checkout_session_id: "cs_1",
    amount_cents: 10000,
    refunded_cents: 0,
    platform_fee_cents: 0,
    stripe_destination_account: "acct_loja",
    stripe_checkout_params: {
      payment_method_types: ["card", "pix"],
      expires_at: Math.floor((AGORA + 20 * 60_000) / 1000),
    },
    created_at: iso(AGORA - 60_000),
    updated_at: iso(AGORA - 60_000),
    ...extra,
  };
}

type Linha = Record<string, unknown>;
/** Mesmas regras de brizu_cobranca_pendencias (migração 20261124001560). */
function pendenciasDe(t: Record<string, Linha[]>, agora: number) {
  const ags = new Map((t.appointments ?? []).map((a) => [a.id, a]));
  const pags = (t.customer_payments ?? []).filter((p) => p.provider === "STRIPE");
  const out: Linha[] = [];
  for (const p of pags) {
    const a = ags.get(p.appointment_id);
    const daRodada = String(p.idempotency_key ?? "").startsWith(`agendamento:${p.appointment_id}:`);
    if (p.status === "PAID" && daRodada && a?.status === "pending") {
      out.push({ tipo: "confirmar", pagamento_id: p.id, agendamento_id: p.appointment_id });
    }
  }
  for (const p of pags) {
    const a = ags.get(p.appointment_id);
    if (
      p.status === "PAID" &&
      String(p.idempotency_key ?? "").startsWith(`agendamento:${p.appointment_id}:`) &&
      Number(p.refunded_cents ?? 0) === 0 &&
      !(t.customer_payment_refunds ?? []).some((r) => r.payment_id === p.id) &&
      p.stripe_checkout_params &&
      a?.status === "canceled" &&
      (a.cancellation_reason === "pagamento_online_nao_concluido" ||
        (!!a.cancelled_at &&
          !!p.paid_at &&
          Date.parse(String(p.paid_at)) > Date.parse(String(a.cancelled_at))))
    ) {
      out.push({ tipo: "estornar", pagamento_id: p.id, agendamento_id: p.appointment_id });
    }
  }
  for (const p of pags) {
    if (p.status !== "PENDING") continue;
    if (!p.appointment_id || !String(p.idempotency_key ?? "").startsWith("agendamento:")) continue;
    const recente = Date.parse(String(p.created_at)) >= agora - DUAS_HORAS;
    out.push({
      tipo: recente ? "conferir" : "encerrar",
      pagamento_id: p.id,
      agendamento_id: p.appointment_id,
    });
  }
  for (const p of pags) {
    if (
      p.status === "PROCESSING" &&
      String(p.idempotency_key ?? "").startsWith(`agendamento:${p.appointment_id}:`) &&
      Date.parse(String(p.updated_at)) < agora - 10 * 60_000
    ) {
      out.push({ tipo: "conciliar", pagamento_id: p.id, agendamento_id: p.appointment_id });
    }
  }
  for (const a of t.appointments ?? []) {
    if (
      a.status === "pending" &&
      a.payment_hold_until &&
      Date.parse(String(a.payment_hold_until)) < agora
    ) {
      out.push({ tipo: "liberar", pagamento_id: null, agendamento_id: a.id });
    }
  }
  return out;
}

const rpcs: Array<{ nome: string; args: unknown }> = [];
function montar(tabelas: {
  appointments?: Linha[];
  customer_payments?: Linha[];
  contas?: Linha[];
  liberar?: string;
  travaOcupada?: boolean;
  /** contestações que o banco manda reler agora (3310) */
  aConferir?: string[];
  /** a busca por contestações novas já foi feita nesta hora */
  buscaFeita?: boolean;
  /** pagos depois da falta, à espera de virar valor retido (3311) */
  aReter?: string[];
  perdeTrava?: boolean;
  estornosRegistrados?: Linha[];
  erros?: Record<string, { message: string }>;
}) {
  rpcs.length = 0;
  estado.repasses = { feitos: 0, falhas: 0 };
  estado.sb = makeSupabaseMock(
    {
      appointments: tabelas.appointments ?? [],
      customer_payments: tabelas.customer_payments ?? [],
      tenant_payment_accounts: tabelas.contas ?? [CONTA],
      customer_payment_refunds: tabelas.estornosRegistrados ?? [],
    },
    {
      gravar: true,
      erros: tabelas.erros,
      rpc: {
        brizu_tentar_trava: (args) => {
          const nome = (args as { p_nome: string }).p_nome;
          if (nome === "contestacoes-novas" || nome === "estornos-do-painel")
            return tabelas.buscaFeita ? null : "dono-busca";
          return tabelas.travaOcupada ? null : "dono-1";
        },
        brizu_contestacoes_a_conferir: () => tabelas.aConferir ?? [],
        brizu_registrar_contestacao: (args) => {
          rpcs.push({ nome: "contestacao", args });
          return [{ pagamento_id: "pag-1", loja_id: "loja-1", situacao: "ganha" }];
        },
        brizu_renovar_trava: () => !tabelas.perdeTrava,
        brizu_soltar_trava: (args) => {
          rpcs.push({ nome: "soltar", args });
          return null;
        },
        brizu_cobranca_pendencias: () => [
          ...pendenciasDe(estado.sb!.tabelas, AGORA),
          ...(tabelas.aReter ?? []).map((id) => ({
            tipo: "reter",
            pagamento_id: `pag-${id}`,
            agendamento_id: id,
          })),
        ],
        brizu_reter_pagamento_tardio: (args) => {
          rpcs.push({ nome: "reter", args });
          return (args as { _appointment_id: string })._appointment_id !== "ag-desfeito";
        },
        brizu_registrar_estorno_do_painel: (args) => {
          rpcs.push({ nome: "painel", args });
          return [
            {
              pagamento_id: "pag-1",
              loja_id: "loja-1",
              situacao: "SUCCEEDED",
              repasse_a_refazer_cents: 0,
            },
          ];
        },
        brizu_confirmar_agendamento_pago: (args) => {
          rpcs.push({ nome: "confirmar", args });
          return "confirmado";
        },
        brizu_liberar_reserva_vencida: (args) => {
          rpcs.push({ nome: "liberar", args });
          return tabelas.liberar ?? "liberado";
        },
      },
    },
  );
}

function stripeFalso(
  opcoes: {
    status?: string;
    pi?: string;
    falhaConsulta?: boolean;
    pago?: boolean;
    contestacoes?: Array<Record<string, unknown>>;
    falhaNaBusca?: boolean;
    estornos?: Array<Record<string, unknown>>;
    falhaNosEstornos?: boolean;
  } = {},
) {
  const retrieve = vi.fn(async (id: string) => {
    if (opcoes.falhaConsulta) throw new Error("stripe fora");
    return {
      id,
      status: opcoes.status ?? "open",
      payment_status: opcoes.pago ? "paid" : "unpaid",
      payment_intent: opcoes.pi ? { id: "pi_1", status: opcoes.pi } : null,
    };
  });
  const expire = vi.fn(async (id: string) => ({ id, status: "expired" }));
  const create = vi.fn();
  const disputes = {
    list: vi.fn(() => ({
      async *[Symbol.asyncIterator]() {
        if (opcoes.falhaNaBusca) throw new Error("stripe fora");
        yield* opcoes.contestacoes ?? [];
      },
    })),
    retrieve: vi.fn(async (id: string) => {
      const d = (opcoes.contestacoes ?? []).find((x) => x.id === id);
      if (!d) throw new Error("stripe fora");
      return d;
    }),
  };
  const refunds = {
    list: vi.fn(() => ({
      async *[Symbol.asyncIterator]() {
        if (opcoes.falhaNosEstornos) throw new Error("stripe fora");
        yield* opcoes.estornos ?? [];
      },
    })),
  };
  return {
    stripe: { checkout: { sessions: { retrieve, expire, create } }, disputes, refunds } as never,
    disputes,
    refunds,
    retrieve,
    expire,
  };
}

const varrer = (stripe: never) => varrerCobrancasDoCliente({ stripe, agora: () => AGORA });

beforeEach(() => {
  vi.unstubAllEnvs();
  vi.stubEnv("PLATFORM_FEE_MODE", "NONE");
  estado.estornos = [];
  estado.falhaEstorno = false;
  estado.conciliacao = { conciliados: 0, falhas: 0 };
  estado.conciliacoes = 0;
  estado.eventos = [];
  estado.webhookSemEfeito = false;
});

describe("varredura da cobrança do cliente final", () => {
  it("pago com agendamento aguardando: confirma (e solta a trava)", async () => {
    montar({
      appointments: [agendamento()],
      customer_payments: [rodada({ status: "PAID", paid_at: null })],
    });
    const r = await varrer(stripeFalso().stripe);
    expect(rpcs).toContainEqual({ nome: "confirmar", args: { p_appointment_id: "ag-1" } });
    expect(rpcs.some((c) => c.nome === "soltar")).toBe(true);
    expect(r.confirmados).toBe(1);
  });

  it("concilia os estornos abertos a cada passada; falha conta como pendência", async () => {
    estado.conciliacao = { conciliados: 2, falhas: 1 };
    montar({ appointments: [agendamento()] });
    const r = await varrer(stripeFalso().stripe);
    expect(estado.conciliacoes).toBe(1);
    expect(r.estornosConciliados).toBe(2);
    expect(r.pendencias).toBe(1);
  });

  it("PROCESSING sem notícia do webhook há 10 min, pago na Stripe: aplica pelo tratamento do webhook", async () => {
    montar({
      appointments: [agendamento()],
      customer_payments: [rodada({ status: "PROCESSING", updated_at: iso(AGORA - 15 * 60_000) })],
    });
    const r = await varrer(stripeFalso({ status: "complete", pago: true }).stripe);
    expect(estado.eventos).toEqual([
      { id: "conciliacao:cs_1:checkout.session.completed", type: "checkout.session.completed" },
    ]);
    expect(r.pagamentosConciliados).toBe(1);
  });

  it("PROCESSING com sessão expirada: vira pagamento que falhou (não expirado sem efeito)", async () => {
    montar({
      appointments: [agendamento()],
      customer_payments: [rodada({ status: "PROCESSING", updated_at: iso(AGORA - 15 * 60_000) })],
    });
    const r = await varrer(stripeFalso({ status: "expired" }).stripe);
    expect(estado.eventos.map((e) => e.type)).toEqual(["checkout.session.async_payment_failed"]);
    expect(r.pagamentosConciliados).toBe(1);
  });

  it("tratamento do webhook sem efeito na linha: não conta como resolvido e adia", async () => {
    estado.webhookSemEfeito = true;
    montar({
      appointments: [agendamento()],
      customer_payments: [rodada({ status: "PROCESSING", updated_at: iso(AGORA - 15 * 60_000) })],
    });
    const r = await varrer(stripeFalso({ status: "complete", pago: true }).stripe);
    expect(r.pagamentosConciliados).toBe(0);
    expect(r.pendencias).toBeGreaterThan(0);
  });

  it("PROCESSING ainda processando na Stripe: não aplica nada e adia", async () => {
    montar({
      appointments: [agendamento()],
      customer_payments: [rodada({ status: "PROCESSING", updated_at: iso(AGORA - 15 * 60_000) })],
    });
    const r = await varrer(stripeFalso({ status: "complete", pi: "processing" }).stripe);
    expect(estado.eventos).toEqual([]);
    expect(r.pendencias).toBeGreaterThan(0);
    expect(estado.sb!.tabelas.customer_payments![0]).toMatchObject({ updated_at: iso(AGORA) });
  });

  it("pagamento PROCESSING que não foi lido conta como pendência e não libera o horário", async () => {
    montar({
      appointments: [agendamento({ payment_hold_until: iso(AGORA - 60_000) })],
      customer_payments: [rodada({ status: "PROCESSING", updated_at: iso(AGORA - 15 * 60_000) })],
      erros: { "customer_payments.select": { message: "fora" } },
    });
    const r = await varrer(stripeFalso({ status: "complete", pago: true }).stripe);
    expect(estado.eventos).toEqual([]);
    expect(r.pendencias).toBeGreaterThan(0);
    expect(rpcs.filter((c) => c.nome === "liberar")).toEqual([]);
  });

  it("reserva vencida com Pix pago cujo webhook se perdeu: concilia em vez de travar", async () => {
    montar({
      appointments: [agendamento({ payment_hold_until: iso(AGORA - 60_000) })],
      customer_payments: [rodada()],
    });
    const r = await varrer(stripeFalso({ status: "complete", pi: "succeeded" }).stripe);
    expect(estado.eventos).toEqual([
      {
        id: "conciliacao:cs_1:checkout.session.async_payment_succeeded",
        type: "checkout.session.async_payment_succeeded",
      },
    ]);
    expect(r.pagamentosConciliados).toBe(1);
    expect(rpcs.filter((c) => c.nome === "liberar")).toEqual([]);
  });

  it("outra varredura em curso: não faz nada", async () => {
    montar({
      appointments: [agendamento()],
      customer_payments: [rodada({ status: "PAID" })],
      travaOcupada: true,
    });
    const r = await varrer(stripeFalso().stripe);
    expect(r.ocupada).toBe(true);
    expect(rpcs).toEqual([]);
  });

  it("pago depois de a varredura liberar o horário: estorna com motivo estável (repetível sem duplicar)", async () => {
    montar({
      appointments: [
        agendamento({
          status: "canceled",
          payment_hold_until: null,
          cancellation_reason: "pagamento_online_nao_concluido",
        }),
      ],
      customer_payments: [rodada({ status: "PAID" })],
    });
    await varrer(stripeFalso().stripe);
    await varrer(stripeFalso().stripe);
    expect(estado.estornos).toEqual([
      { id: "p1", motivo: "agendamento_cancelado:ag-1:p1" },
      { id: "p1", motivo: "agendamento_cancelado:ag-1:p1" },
    ]);
  });

  it("no-show pago: não estorna sozinho (reter o sinal é decisão da loja)", async () => {
    montar({
      appointments: [agendamento({ status: "no_show", payment_hold_until: null })],
      customer_payments: [rodada({ status: "PAID" })],
    });
    await varrer(stripeFalso().stripe);
    expect(estado.estornos).toEqual([]);
  });

  it("pago em agendamento sem reserva (rodada anterior ao deploy): confirma", async () => {
    montar({
      appointments: [agendamento({ payment_hold_until: null })],
      customer_payments: [rodada({ status: "PAID" })],
    });
    const r = await varrer(stripeFalso().stripe);
    expect(r.confirmados).toBe(1);
  });

  it("solta a trava com o token de posse", async () => {
    montar({ appointments: [agendamento()] });
    await varrer(stripeFalso().stripe);
    expect(rpcs).toContainEqual({
      nome: "soltar",
      args: { p_nome: "varredura-cobranca-cliente", p_dono: "dono-1" },
    });
  });

  it("rodada antiga sem sessão conhecida e validade vencida: cancela sem criar sessão", async () => {
    montar({
      appointments: [agendamento({ status: "confirmed", payment_hold_until: null })],
      customer_payments: [
        rodada({
          created_at: iso(AGORA - 30 * 60 * 60 * 1000),
          provider_checkout_session_id: null,
          stripe_checkout_params: {
            payment_method_types: ["card"],
            expires_at: Math.floor((AGORA - 29 * 60 * 60 * 1000) / 1000),
          },
        }),
      ],
    });
    const s = stripeFalso();
    const r = await varrer(s.stripe);
    expect(
      (s.stripe as { checkout: { sessions: { create: { mock: { calls: unknown[] } } } } }).checkout
        .sessions.create.mock.calls,
    ).toEqual([]);
    expect(r.rodadasEncerradas).toBe(1);
  });

  it("estorno manual parcial feito pela loja: a varredura não completa sozinha", async () => {
    montar({
      appointments: [
        agendamento({ status: "canceled", cancellation_reason: "pagamento_online_nao_concluido" }),
      ],
      customer_payments: [rodada({ status: "PARTIALLY_REFUNDED", refunded_cents: 5000 })],
    });
    await varrer(stripeFalso().stripe);
    expect(estado.estornos).toEqual([]);
  });

  it("pago com tentativa de estorno já registrada: não pede outra", async () => {
    montar({
      appointments: [
        agendamento({ status: "canceled", cancellation_reason: "pagamento_online_nao_concluido" }),
      ],
      customer_payments: [rodada({ status: "PAID" })],
      estornosRegistrados: [{ id: "r1", payment_id: "p1", status: "PENDING" }],
    });
    await varrer(stripeFalso().stripe);
    expect(estado.estornos).toEqual([]);
  });

  it("perde a posse da trava no meio das confirmações: para", async () => {
    const pagos = Array.from({ length: 12 }, (_, i) =>
      rodada({
        id: `p${i}`,
        appointment_id: `ag-${i}`,
        status: "PAID",
        idempotency_key: `agendamento:ag-${i}:1`,
      }),
    );
    montar({
      appointments: pagos.map((_, i) => agendamento({ id: `ag-${i}` })),
      customer_payments: pagos,
      perdeTrava: true,
    });
    const r = await varrer(stripeFalso().stripe);
    expect(r.confirmados).toBe(9);
    expect(r.pendencias).toBeGreaterThan(0);
  });

  it("PENDING da Stripe de outro fluxo (sem chave de agendamento): a varredura não mexe", async () => {
    montar({
      appointments: [agendamento()],
      customer_payments: [rodada({ idempotency_key: "outro:1", appointment_id: null })],
    });
    const { stripe, retrieve, expire } = stripeFalso();
    await varrer(stripe);
    expect(retrieve).not.toHaveBeenCalled();
    expect(expire).not.toHaveBeenCalled();
    expect(estado.sb!.tabelas.customer_payments![0]).toMatchObject({ status: "PENDING" });
  });

  it("duas rodadas pagas do mesmo agendamento liberado: um estorno independente para cada", async () => {
    montar({
      appointments: [
        agendamento({ status: "canceled", cancellation_reason: "pagamento_online_nao_concluido" }),
      ],
      customer_payments: [
        rodada({ id: "p1", status: "PAID" }),
        rodada({ id: "p2", status: "PAID", idempotency_key: "agendamento:ag-1:2" }),
      ],
    });
    await varrer(stripeFalso().stripe);
    expect(estado.estornos).toEqual([
      { id: "p1", motivo: "agendamento_cancelado:ag-1:p1" },
      { id: "p2", motivo: "agendamento_cancelado:ag-1:p2" },
    ]);
  });

  it("pago já totalmente estornado: não estorna de novo", async () => {
    montar({
      appointments: [
        agendamento({
          status: "canceled",
          payment_hold_until: null,
          cancellation_reason: "pagamento_online_nao_concluido",
        }),
      ],
      customer_payments: [rodada({ status: "PARTIALLY_REFUNDED", refunded_cents: 10000 })],
    });
    await varrer(stripeFalso().stripe);
    expect(estado.estornos).toEqual([]);
  });

  it("agendamento cancelado pela loja ou pelo cliente depois do pago: não estorna sozinho", async () => {
    montar({
      appointments: [
        agendamento({
          status: "canceled",
          payment_hold_until: null,
          cancellation_reason: null,
          cancelled_at: iso(AGORA - 60_000),
        }),
      ],
      customer_payments: [rodada({ status: "PAID", paid_at: iso(AGORA - 5 * 60_000) })],
    });
    await varrer(stripeFalso().stripe);
    expect(estado.estornos).toEqual([]);
  });

  it("cliente pagou um agendamento que já estava cancelado: estorna sozinho", async () => {
    montar({
      appointments: [
        agendamento({
          status: "canceled",
          cancellation_reason: null,
          cancelled_at: iso(AGORA - 5 * 60_000),
        }),
      ],
      customer_payments: [rodada({ status: "PAID", paid_at: iso(AGORA - 60_000) })],
    });
    await varrer(stripeFalso().stripe);
    expect(estado.estornos).toEqual([{ id: "p1", motivo: "agendamento_cancelado:ag-1:p1" }]);
  });

  it("PAID da Stripe de outro fluxo no mesmo agendamento (com corpo): não estorna nem confirma", async () => {
    montar({
      appointments: [
        agendamento({ status: "canceled", cancellation_reason: "pagamento_online_nao_concluido" }),
      ],
      customer_payments: [rodada({ status: "PAID", idempotency_key: "outro-fluxo:1" })],
    });
    await varrer(stripeFalso().stripe);
    expect(estado.estornos).toEqual([]);
    expect(rpcs.filter((c) => c.nome === "confirmar")).toEqual([]);
  });

  it("pago antigo (fora desta cobrança, sem corpo congelado): não estorna sozinho", async () => {
    montar({
      appointments: [
        agendamento({ status: "canceled", cancellation_reason: "pagamento_online_nao_concluido" }),
      ],
      customer_payments: [rodada({ status: "PAID", stripe_checkout_params: null })],
    });
    await varrer(stripeFalso().stripe);
    expect(estado.estornos).toEqual([]);
  });

  it("estorno indisponível: conta como pendência (tenta no próximo minuto)", async () => {
    estado.falhaEstorno = true;
    montar({
      appointments: [
        agendamento({ status: "canceled", cancellation_reason: "pagamento_online_nao_concluido" }),
      ],
      customer_payments: [rodada({ status: "PAID" })],
    });
    const r = await varrer(stripeFalso().stripe);
    expect(r.pendencias).toBeGreaterThan(0);
  });

  it("rodada aberta de agendamento cancelado: expira na Stripe e cancela a linha", async () => {
    montar({
      appointments: [agendamento({ status: "canceled", payment_hold_until: null })],
      customer_payments: [rodada()],
    });
    const { stripe, expire } = stripeFalso();
    const r = await varrer(stripe);
    expect(expire).toHaveBeenCalledWith("cs_1");
    expect(r.rodadasEncerradas).toBe(1);
    expect(estado.sb!.tabelas.customer_payments![0]).toMatchObject({ status: "CANCELLED" });
  });

  for (const [caso, conta] of [
    ["subconta trocada", { ...CONTA, stripe_connected_account_id: "acct_outra" }],
    ["subconta inativa", { ...CONTA, stripe_status: "RESTRICTED" }],
    ["Pix desligado", { ...CONTA, pix_enabled: false }],
    [
      "política virou sinal",
      { ...CONTA, policy_type: "DEPOSIT", deposit_type: "PERCENTAGE", deposit_value: 30 },
    ],
  ] as const) {
    it(`conta mudou depois da sessão (${caso}): encerra a rodada`, async () => {
      montar({ appointments: [agendamento()], customer_payments: [rodada()], contas: [conta] });
      const { stripe, expire } = stripeFalso();
      const r = await varrer(stripe);
      expect(expire).toHaveBeenCalledWith("cs_1");
      expect(r.rodadasEncerradas).toBe(1);
    });
  }

  it("preço do agendamento mudou depois da sessão: encerra a rodada", async () => {
    montar({ appointments: [agendamento({ price: 80 })], customer_payments: [rodada()] });
    const { stripe, expire } = stripeFalso();
    await varrer(stripe);
    expect(expire).toHaveBeenCalledWith("cs_1");
  });

  it("rodada válida e reserva no prazo: não mexe em nada", async () => {
    montar({ appointments: [agendamento()], customer_payments: [rodada()] });
    const { stripe, retrieve, expire } = stripeFalso();
    const r = await varrer(stripe);
    expect(retrieve).not.toHaveBeenCalled();
    expect(expire).not.toHaveBeenCalled();
    expect(rpcs.filter((c) => c.nome !== "soltar")).toEqual([]);
    expect(r).toMatchObject({ rodadasEncerradas: 0, reservasLiberadas: 0, pendencias: 0 });
  });

  it("rodada PENDING antiga (mais de 2 h, sessão morta): é encerrada mesmo com tudo igual", async () => {
    montar({
      appointments: [agendamento({ status: "confirmed", payment_hold_until: null })],
      customer_payments: [rodada({ created_at: iso(AGORA - 30 * 60 * 60 * 1000) })],
    });
    const { stripe } = stripeFalso({ status: "expired" });
    const r = await varrer(stripe);
    expect(r.rodadasEncerradas).toBe(1);
    expect(estado.sb!.tabelas.customer_payments![0]).toMatchObject({ status: "CANCELLED" });
  });

  it("rodada antiga sem como provar o estado: vai para o fim do rodízio e não libera", async () => {
    montar({
      appointments: [agendamento({ payment_hold_until: iso(AGORA - 60_000) })],
      customer_payments: [
        rodada({
          created_at: iso(AGORA - 30 * 60 * 60 * 1000),
          updated_at: iso(AGORA - 30 * 60 * 60 * 1000),
          provider_checkout_session_id: null,
          stripe_checkout_params: null,
        }),
      ],
    });
    const r = await varrer(stripeFalso().stripe);
    expect(rpcs.filter((c) => c.nome === "liberar")).toEqual([]);
    expect(estado.sb!.tabelas.customer_payments![0]).toMatchObject({
      status: "PENDING",
      updated_at: iso(AGORA),
    });
    expect(r.pendencias).toBeGreaterThan(0);
  });

  it("reserva vencida: encerra a rodada aberta e só então libera o horário", async () => {
    montar({
      appointments: [agendamento({ payment_hold_until: iso(AGORA - 60_000) })],
      customer_payments: [rodada()],
    });
    const { stripe, expire } = stripeFalso();
    const r = await varrer(stripe);
    expect(expire).toHaveBeenCalledWith("cs_1");
    expect(rpcs).toContainEqual({ nome: "liberar", args: { p_appointment_id: "ag-1" } });
    expect(r.reservasLiberadas).toBe(1);
  });

  it("reserva vencida com pagamento em andamento (3DS): não libera", async () => {
    montar({
      appointments: [agendamento({ payment_hold_until: iso(AGORA - 60_000) })],
      customer_payments: [rodada()],
    });
    const { stripe, expire } = stripeFalso({ pi: "requires_action" });
    const r = await varrer(stripe);
    expect(expire).not.toHaveBeenCalled();
    expect(rpcs.filter((c) => c.nome === "liberar")).toEqual([]);
    expect(r.pendencias).toBeGreaterThan(0);
  });

  it("Stripe fora do ar com reserva vencida: não libera (falha fechada)", async () => {
    montar({
      appointments: [agendamento({ payment_hold_until: iso(AGORA - 60_000) })],
      customer_payments: [rodada()],
    });
    const r = await varrer(stripeFalso({ falhaConsulta: true }).stripe);
    expect(rpcs.filter((c) => c.nome === "liberar")).toEqual([]);
    expect(r.pendencias).toBeGreaterThan(0);
  });

  it("reserva vencida sem rodada: libera (o banco ainda confere pagamento)", async () => {
    montar({ appointments: [agendamento({ payment_hold_until: iso(AGORA - 60_000) })] });
    const r = await varrer(stripeFalso().stripe);
    expect(r.reservasLiberadas).toBe(1);
  });

  it("leitura das rodadas falha: nada é liberado e conta pendência", async () => {
    montar({
      appointments: [agendamento({ payment_hold_until: iso(AGORA - 60_000) })],
      customer_payments: [rodada()],
      erros: { "customer_payments.select": { message: "fora" } },
    });
    const { stripe, expire } = stripeFalso();
    const r = await varrer(stripe);
    expect(expire).not.toHaveBeenCalled();
    expect(rpcs.filter((c) => c.nome === "liberar")).toEqual([]);
    expect(r.pendencias).toBeGreaterThan(0);
  });
});

describe("varredura: contestações (3310)", () => {
  const dp = (id: string) => ({
    id,
    amount: 5000,
    charge: "ch_1",
    payment_intent: "pi_1",
    status: "won",
    created: 1_765_100_000,
    evidence_details: { due_by: null },
  });
  const gravadas = () =>
    rpcs
      .filter((c) => c.nome === "contestacao")
      .map((c) => (c.args as { _stripe_dispute_id: string })._stripe_dispute_id);

  it("aviso perdido: acha as novas na lista da Stripe e relê as que o banco pede", async () => {
    montar({ aConferir: ["dp_velha"] });
    const s = stripeFalso({ contestacoes: [dp("dp_velha")] });
    s.disputes.list.mockImplementationOnce(() => ({
      async *[Symbol.asyncIterator]() {
        yield dp("dp_nova");
      },
    }));
    const r = await varrer(s.stripe);
    expect(gravadas()).toEqual(["dp_nova", "dp_velha"]);
    expect(r.contestacoesConferidas).toBe(2);
    expect(r.pendencias).toBe(0);
    // as dos últimos 30 dias, que ainda podem estar no prazo de resposta
    expect(s.disputes.list).toHaveBeenCalledWith({
      created: { gte: Math.floor(AGORA / 1000) - 30 * 86_400 },
      limit: 100,
    });
    // a busca segura a hora: não solta a trava dela
    expect(rpcs).not.toContainEqual({
      nome: "soltar",
      args: { p_nome: "contestacoes-novas", p_dono: "dono-busca" },
    });
  });

  it("a busca já foi feita nesta hora: não pede a lista de novo", async () => {
    montar({ buscaFeita: true });
    const s = stripeFalso();
    await varrer(s.stripe);
    expect(s.disputes.list).not.toHaveBeenCalled();
  });

  it("a busca falhou: conta como pendência e solta a trava, para tentar no próximo minuto", async () => {
    montar({});
    const r = await varrer(stripeFalso({ falhaNaBusca: true }).stripe);
    expect(r.pendencias).toBe(1);
    expect(rpcs).toContainEqual({
      nome: "soltar",
      args: { p_nome: "contestacoes-novas", p_dono: "dono-busca" },
    });
  });

  it("depois de ler as contestações, acerta os repasses e soma o resultado", async () => {
    montar({ aConferir: ["dp_boa"], buscaFeita: true });
    estado.repasses = { feitos: 2, falhas: 1 };
    const r = await varrer(stripeFalso({ contestacoes: [dp("dp_boa")] }).stripe);
    expect(estado.lidasAntesDoRepasse).toEqual(["dp_boa"]);
    expect(r.repassesAcertados).toBe(2);
    expect(r.pendencias).toBe(1);
  });

  it("uma que falha não impede as outras", async () => {
    montar({ aConferir: ["dp_some", "dp_boa"], buscaFeita: true });
    const r = await varrer(stripeFalso({ contestacoes: [dp("dp_boa")] }).stripe);
    expect(gravadas()).toEqual(["dp_boa"]);
    expect(r.contestacoesConferidas).toBe(1);
    expect(r.pendencias).toBe(1);
  });
});

describe("varredura: estornos do painel e pagamento depois da falta (3311)", () => {
  const re = (id: string, extra: Record<string, unknown> = {}) => ({
    id,
    amount: 2000,
    status: "succeeded",
    payment_intent: "pi_1",
    failure_reason: null,
    metadata: {},
    transfer_reversal: { id: "trr_1", amount: 700 },
    ...extra,
  });
  const registrados = () => rpcs.filter((c) => c.nome === "painel").map((c) => c.args);
  const TRAVA_SOLTA = {
    nome: "soltar",
    args: { p_nome: "estornos-do-painel", p_dono: "dono-busca" },
  };

  it("aviso perdido: registra os do painel e deixa os do Brizu com a conciliação deles", async () => {
    montar({});
    const s = stripeFalso({
      estornos: [re("re_app", { metadata: { brizu_estorno: "x" } }), re("re_painel")],
    });
    const r = await varrer(s.stripe);
    expect(registrados()).toEqual([
      expect.objectContaining({ _stripe_refund_id: "re_painel", _repasse_cents: 700 }),
    ]);
    expect(r.estornosDoPainel).toBe(1);
    expect(r.pendencias).toBe(0);
    expect(s.refunds.list).toHaveBeenCalledWith({
      created: { gte: Math.floor(AGORA / 1000) - 30 * 86_400 },
      limit: 100,
      expand: ["data.transfer_reversal"],
    });
    expect(rpcs).not.toContainEqual(TRAVA_SOLTA);
  });

  it("já buscou nesta hora: não pede a lista; busca que falhou: solta a trava", async () => {
    montar({ buscaFeita: true });
    const s = stripeFalso();
    await varrer(s.stripe);
    expect(s.refunds.list).not.toHaveBeenCalled();

    montar({});
    const r = await varrer(stripeFalso({ falhaNosEstornos: true }).stripe);
    expect(r.pendencias).toBe(1);
    expect(rpcs).toContainEqual(TRAVA_SOLTA);
  });

  it("pago depois da falta: vira valor retido; a falta desfeita no meio não conta", async () => {
    montar({ aReter: ["ag-falta", "ag-desfeito"] });
    const r = await varrer(stripeFalso().stripe);
    expect(rpcs.filter((c) => c.nome === "reter").map((c) => c.args)).toEqual([
      { _appointment_id: "ag-falta" },
      { _appointment_id: "ag-desfeito" },
    ]);
    expect(r.retidos).toBe(1);
    expect(r.pendencias).toBe(0);
  });
});
