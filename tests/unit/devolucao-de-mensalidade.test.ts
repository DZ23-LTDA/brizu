/**
 * Item 1.210: a plataforma devolve uma mensalidade paga. A Stripe e o banco são falsos, em memória; da função que a tela
 * chama e do webhook até a gravação o código é o de verdade. As regras da reserva no banco são provadas em
 * tests/sql/devolucao-de-mensalidade.sql; aqui elas são repetidas no dublê.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { makeSupabaseMock } from "../setup/supabase-mock";

type Linha = Record<string, unknown>;
const DIA = 86_400;
const AGORA = Math.floor(Date.now() / 1000);
const LOJA = "00000000-0000-4000-8000-000000000001";
const OUTRA = "00000000-0000-4000-8000-000000000002";
const PEDIDO = "00000000-0000-4000-8000-0000000000a1";
const PEDIDO_2 = "00000000-0000-4000-8000-0000000000a2";

const estado = vi.hoisted(() => ({
  sb: null as null | ReturnType<typeof import("../setup/supabase-mock").makeSupabaseMock>,
  papel: true,
  evento: null as unknown,
  sub: {} as Record<string, unknown>,
  faturas: [] as Record<string, unknown>[],
  cobrancas: [] as Record<string, unknown>[],
  estornos: [] as Record<string, unknown>[],
  contestacoes: [] as Record<string, unknown>[],
  chaves: new Map<string, Record<string, unknown>>(),
  pedidosDeEstorno: 0,
  situacaoDoEstorno: "succeeded",
  erroAoDevolver: null as null | (() => void),
  cancelarFalha: false,
  registroFora: false,
  lidasNoRegistro: -1,
  consultaFalha: null as null | "estornos" | "pagamento",
  aoReservar: null as null | (() => unknown),
  emails: [] as { to: string; subject: string; text: string }[],
  pushes: [] as (string | undefined)[],
}));

const foraDoAr = () => Object.assign(new Error("fora do ar"), { type: "StripeConnectionError" });
const pagina = <T>(itens: T[], falhaNoFim = false) => ({
  async *[Symbol.asyncIterator]() {
    yield* itens;
    if (falhaNoFim) throw foraDoAr();
  },
});

vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => (options: unknown) => ({ options }),
}));
vi.mock("@tanstack/react-start", () => ({
  createServerFn: () => {
    let validar = (d: unknown) => d;
    const f = {
      middleware: () => f,
      validator: (v: typeof validar) => {
        validar = v;
        return f;
      },
      handler: (h: (a: unknown) => unknown) => (a: { data: unknown; context: unknown }) =>
        Promise.resolve().then(() => h({ ...a, data: validar(a.data) })),
    };
    return f;
  },
}));
vi.mock("@/integrations/supabase/auth-middleware", () => ({ requireSupabaseAuth: {} }));
vi.mock("@/lib/plataforma/origem-do-pedido.server", () => ({
  origemDoPedido: () => ({ ip: null, navegador: null }),
}));
vi.mock("@/lib/infra/logger", () => ({
  logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() },
}));
vi.mock("@/integrations/supabase/client.server", () => ({
  get supabaseAdmin() {
    return estado.sb;
  },
}));
vi.mock("@/lib/email/send.server", () => ({
  sendEmail: async (m: { to: string; subject: string; text: string }) => {
    estado.emails.push(m);
    return { ok: true };
  },
}));
vi.mock("@/lib/infra/push.server", () => ({
  sendPushToUser: async (_para: string, { url }: { url?: string }) => {
    estado.pushes.push(url);
    return { sent: 0 };
  },
}));
// o código segue o de verdade; aqui só se conta quem foi chamado e o que devolveu
vi.mock("@/lib/financeiro/estorno-do-painel.server", { spy: true });
vi.mock("@/lib/financeiro/billing/devolucao-do-plano.server", { spy: true });
vi.mock("@/lib/financeiro/stripe.server", async (orig) => ({
  ...(await orig<typeof import("@/lib/financeiro/stripe.server")>()),
  verifyWebhook: async () => estado.evento,
  createStripeClient: () => ({
    subscriptions: {
      retrieve: async () => ({ ...estado.sub }),
      list: (p: { status: string }) =>
        pagina(p.status === "all" || p.status === estado.sub.status ? [estado.sub] : []),
      cancel: async () => {
        if (estado.cancelarFalha) {
          throw foraDoAr();
        }
        estado.sub.status = "canceled";
      },
      update: async (_: string, p: Linha) => Object.assign(estado.sub, p),
    },
    invoices: {
      retrieve: async (id: string) => estado.faturas.find((f) => f.id === id),
      list: () => pagina(estado.faturas),
    },
    invoicePayments: {
      list: (p: { invoice?: string; payment?: { payment_intent: string } }) =>
        pagina(
          estado.faturas
            .filter((f) => (p.invoice ? f.id === p.invoice : f.pi === p.payment!.payment_intent))
            .map((f) => ({ invoice: f, payment: { payment_intent: f.pi } })),
        ),
    },
    paymentIntents: {
      retrieve: async (id: string) => {
        if (estado.consultaFalha === "pagamento") throw foraDoAr();
        return {
          id,
          latest_charge: { ...estado.cobrancas.find((c) => c.payment_intent === id) },
        };
      },
    },
    charges: {
      list: () => pagina(estado.cobrancas),
      retrieve: async (id: string) => estado.cobrancas.find((c) => c.id === id),
    },
    disputes: {
      list: (p: { charge: string }) =>
        pagina(estado.contestacoes.filter((d) => d.charge === p.charge)),
    },
    refunds: {
      create: async (
        p: { payment_intent: string; amount: number; metadata: Linha },
        o: { idempotencyKey: string },
      ) => {
        estado.pedidosDeEstorno++;
        const antes = estado.chaves.get(o.idempotencyKey);
        if (antes) return antes;
        const e = estornar(p.payment_intent, p.amount, p.metadata);
        estado.chaves.set(o.idempotencyKey, e);
        estado.erroAoDevolver?.();
        return e;
      },
      retrieve: async (id: string) => ({ ...estado.estornos.find((e) => e.id === id) }),
      list: (p: { charge?: string; payment_intent?: string }) =>
        pagina(
          estado.estornos.filter((e) =>
            p.charge ? e.charge === p.charge : e.payment_intent === p.payment_intent,
          ),
          estado.consultaFalha === "estornos",
        ),
    },
  }),
}));

function estornar(pi: string, amount: number, metadata: Linha = {}): Linha {
  const c = estado.cobrancas.find((x) => x.payment_intent === pi)!;
  const e = {
    object: "refund",
    id: `re_${estado.estornos.length + 1}`,
    charge: c.id,
    payment_intent: pi,
    amount,
    metadata,
    status: estado.situacaoDoEstorno,
  };
  estado.estornos.push(e);
  c.amount_refunded = (c.amount_refunded as number) + amount;
  c.refunded = c.amount_refunded === c.amount_captured;
  return e;
}

function pagar(n: number, inicio: number) {
  estado.faturas.push({
    id: `in_${n}`,
    status: "paid",
    currency: "brl",
    created: inicio,
    amount_paid: 9900,
    pi: `pi_${n}`,
    status_transitions: { paid_at: inicio },
    parent: { subscription_details: { subscription: "sub_1" } },
    lines: { data: [{ period: { start: inicio, end: inicio + 30 * DIA } }] },
  });
  estado.cobrancas.push({
    object: "charge",
    id: `ch_${n}`,
    payment_intent: `pi_${n}`,
    amount_captured: 9900,
    amount_refunded: 0,
    refunded: false,
    disputed: false,
    payment_method_details: { type: "card" },
  });
}

const devolucoes = () => estado.sb!.tabelas.brizu_devolucoes_do_plano as Linha[];
const loja = () => (estado.sb!.tabelas.shops as Linha[])[0]!;
const auditoria = () => estado.sb!.tabelas.platform_audit_log as Linha[];

async function reservar(a: Linha) {
  await estado.aoReservar?.();
  const erro = (message: string) => ({ data: null, error: { message } });
  if (devolucoes().some((d) => d.id === a._pedido)) return false;
  const doPagamento = devolucoes().filter((d) => d.pagamento === a._pagamento);
  if (doPagamento.some((d) => ["reservada", "pendente"].includes(d.situacao as string)))
    return erro("DEVOLUCAO_EM_ANDAMENTO");
  const porAqui = doPagamento
    .filter((d) => d.situacao === "devolvida")
    .reduce((t, d) => t + (d.valor_cents as number), 0);
  if (porAqui > (a._ja_devolvido_cents as number)) return erro("DEVOLUCAO_SALDO_MUDOU");
  devolucoes().push({
    id: a._pedido,
    shop_id: a._shop_id,
    ambiente: a._ambiente,
    assinatura: a._assinatura,
    fatura: a._fatura,
    pagamento: a._pagamento,
    meio: a._meio,
    periodo_inicio: a._periodo_inicio,
    periodo_fim: a._periodo_fim,
    valor_cents: a._valor_cents,
    motivo: a._motivo,
    escolha: a._escolha,
    pedida_por: a._por,
    situacao: "reservada",
    id_na_stripe: null,
    erro: null,
    plano_em: null,
    plano_erro: null,
    aviso: null,
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
  });
  return true;
}

beforeEach(() => {
  vi.stubEnv("STRIPE_ENV", "sandbox");
  Object.assign(estado, {
    papel: true,
    faturas: [],
    cobrancas: [],
    estornos: [],
    contestacoes: [],
    chaves: new Map(),
    pedidosDeEstorno: 0,
    situacaoDoEstorno: "succeeded",
    erroAoDevolver: null,
    cancelarFalha: false,
    registroFora: false,
    lidasNoRegistro: -1,
    consultaFalha: null,
    aoReservar: null,
    emails: [],
    pushes: [],
    sub: {
      id: "sub_1",
      status: "active",
      customer: "cus_1",
      created: AGORA - 40 * DIA,
      cancel_at_period_end: false,
      metadata: { shop_id: LOJA, userId: "ana" },
      latest_invoice: null,
      items: {
        data: [
          {
            price: { id: "price_x", lookup_key: "pro_monthly", product: "prod_1" },
            current_period_start: AGORA - 10 * DIA,
            current_period_end: AGORA + 20 * DIA,
          },
        ],
      },
    },
  });
  pagar(1, AGORA - 40 * DIA);
  pagar(2, AGORA - 10 * DIA);
  estado.sb = makeSupabaseMock(
    {
      shops: [
        {
          id: LOJA,
          name: "Salão da Ana",
          owner_id: "ana",
          plan: "pro",
          plan_status: "active",
          plan_cycle: "monthly",
          plan_origem: "stripe",
          plan_expires_at: new Date((AGORA + 20 * DIA) * 1000).toISOString(),
        },
      ],
      stripe_subscriptions: [
        {
          id: "s1",
          stripe_subscription_id: "sub_1",
          shop_id: LOJA,
          user_id: "ana",
          environment: "sandbox",
          status: "active",
          current_period_end: new Date((AGORA + 20 * DIA) * 1000).toISOString(),
          created_at: "2026-11-01T00:00:00Z",
          shops: { name: "Salão da Ana" },
        },
      ],
      brizu_devolucoes_do_plano: [],
      payment_provider_events: [],
      platform_audit_log: [],
      integration_logs: [],
      customer_payments: [],
      pix_charges: [],
      appointments: [
        { id: "h1", shop_id: LOJA, status: "confirmed", starts_at: "2099-01-01T12:00:00Z" },
        { id: "h2", shop_id: LOJA, status: "cancelled", starts_at: "2099-01-01T12:00:00Z" },
        { id: "h3", shop_id: LOJA, status: "confirmed", starts_at: "2020-01-01T12:00:00Z" },
      ],
      user_roles: [{ user_id: "equipe", role: "super_admin" }],
    },
    {
      gravar: true,
      unicas: { payment_provider_events: ["provider", "event_id"] },
      padroes: { payment_provider_events: { received_at: new Date().toISOString() } },
      rpc: {
        has_role: () => estado.papel,
        brizu_suporte_consultou_cobranca: () => {
          estado.lidasNoRegistro = vi.mocked(lerMensalidades).mock.calls.length;
          return estado.registroFora
            ? { data: null, error: { code: "P0001", message: "registro fora" } }
            : null;
        },
        // o banco não acha a cobrança do plano entre as do cliente final
        brizu_registrar_estorno_do_painel: () => [],
        brizu_reservar_devolucao_do_plano: (a) => reservar(a as Linha),
        brizu_gravar_estado_assinatura: (a) => {
          const x = a as Linha;
          Object.assign(loja(), { plan_status: x._status });
          return [{ gravado: true, vencimento: loja().plan_expires_at }];
        },
      },
    },
  );
  Object.assign(estado.sb, {
    auth: {
      admin: {
        getUserById: async (id: string) => ({ data: { user: { email: `${id}@exemplo.test` } } }),
      },
    },
  });
});
afterEach(() => {
  vi.unstubAllEnvs();
});

const claims = (minutos = 1, aal = "aal2") => ({
  aal,
  amr: [{ method: "totp", timestamp: AGORA - minutos * 60 }],
});
const contexto = (c: unknown = claims()) => ({ supabase: estado.sb, userId: "equipe", claims: c });

async function devolver(muda: Linha = {}, c?: unknown) {
  const { devolverMensalidadeDaLoja } =
    await import("@/lib/plataforma/devolucao-do-plano.functions");
  const chamar = devolverMensalidadeDaLoja as unknown as (a: unknown) => Promise<Linha>;
  return chamar({
    data: {
      pedido: PEDIDO,
      shopId: LOJA,
      fatura: "in_2",
      valorCentavos: 9900,
      jaDevolvidoCentavos: 0,
      valorDigitado: "99,00",
      motivo: "cobrança repetida",
      escolha: "manter",
      ...muda,
    },
    context: contexto(c),
  });
}
const parte = (muda: Linha = {}) =>
  devolver({ valorCentavos: 3000, valorDigitado: "R$ 30,00", ...muda });

async function ler() {
  const { mensalidadesDaLoja } = await import("@/lib/plataforma/devolucao-do-plano.functions");
  const chamar = mensalidadesDaLoja as unknown as (
    a: unknown,
  ) => Promise<import("@/lib/plataforma/devolucao-do-plano").MensalidadesDaLoja>;
  return chamar({ data: { shopId: LOJA }, context: contexto() });
}

async function avisar(type: string, object: unknown) {
  estado.evento = { id: "evt_1", type, data: { object } };
  const { Route } = await import("@/routes/webhook/stripe");
  const { POST } = (
    Route as unknown as {
      options: { server: { handlers: { POST: (a: { request: Request }) => Promise<Response> } } };
    }
  ).options.server.handlers;
  const r = await POST({
    request: new Request("https://brizu.test/webhook/stripe?env=sandbox", {
      method: "POST",
      body: "{}",
    }),
  });
  expect(r.status).toBe(200);
}
const conferir = async () =>
  (await import("@/lib/financeiro/billing/devolucao-do-plano.server")).conferirDevolucoes();
const envelhecer = (minutos: number) =>
  Object.assign(devolucoes()[0]!, {
    created_at: new Date(Date.now() - minutos * 60_000).toISOString(),
  });

await import("@/routes/webhook/stripe");
await import("@/lib/plataforma/devolucao-do-plano.functions");
const { lerMensalidades } = await import("@/lib/financeiro/billing/devolucao-do-plano.server");

describe("quem pode devolver", () => {
  it("sem o papel, sem segundo fator ou com entrada antiga: nada sai", async () => {
    estado.papel = false;
    await expect(devolver()).rejects.toThrow("Forbidden");
    estado.papel = true;
    await expect(devolver({}, claims(1, "aal1"))).rejects.toThrow("mfa_required");
    expect(await devolver({}, claims(16))).toEqual({ resultado: "reautenticar" });
    expect(estado.pedidosDeEstorno).toBe(0);
    expect(devolucoes()).toHaveLength(0);
  });

  it("o valor escrito na confirmação é comparado no servidor", async () => {
    for (const valorDigitado of ["9,90", "990,00", "", "99,01", "noventa e nove"]) {
      expect((await devolver({ valorDigitado })).resultado).toBe("recusada");
    }
    expect(estado.pedidosDeEstorno).toBe(0);
    expect((await devolver({ valorDigitado: "99" })).resultado).toBe("devolvida");
    expect(estado.pedidosDeEstorno).toBe(1);
  });

  it("motivo vazio, valor quebrado ou negativo não passam da porta", async () => {
    for (const ruim of [{ motivo: "  " }, { valorCentavos: 10.5 }, { valorCentavos: -1 }]) {
      await expect(devolver(ruim)).rejects.toThrow();
    }
    expect(estado.pedidosDeEstorno).toBe(0);
  });

  it("sem registro na auditoria, nada é devolvido", async () => {
    const from = estado.sb!.from;
    estado.sb!.from = ((t: string) => {
      if (t === "platform_audit_log") throw new Error("fora do ar");
      return from(t);
    }) as typeof from;
    await expect(devolver()).rejects.toThrow("auditoria");
    expect(estado.pedidosDeEstorno).toBe(0);
  });
});

describe("uma vez só, e nunca além do pago", () => {
  it("dois toques no mesmo pedido: um estorno", async () => {
    // o segundo toque começa com o primeiro já na reserva, e os dois reservam juntos
    let segundo: Promise<Linha> | undefined;
    let soltar = () => {};
    const juntos = new Promise<void>((ok) => (soltar = ok));
    estado.aoReservar = () => {
      if (segundo) soltar();
      else segundo = devolver();
      return juntos;
    };
    await devolver();
    await segundo;
    const reservas = estado.sb!.chamadasRpc.filter(
      (c) => c.nome === "brizu_reservar_devolucao_do_plano",
    );
    expect(reservas).toHaveLength(2);
    // a chave da Stripe juntaria os dois; aqui quem segura é a reserva
    expect(estado.pedidosDeEstorno).toBe(1);
    expect((await devolver()).resultado).toBe("devolvida");
    expect(estado.estornos).toHaveLength(1);
    expect(estado.emails).toHaveLength(1);
  });

  it("duas abas com a mesma tela: a segunda é recusada", async () => {
    await parte();
    const r = await parte({ pedido: PEDIDO_2 });
    expect(r).toMatchObject({ resultado: "recusada" });
    expect(r.mensagem).toContain("mudou");
    expect(estado.estornos).toHaveLength(1);
  });

  it("a outra aba devolve entre a leitura da Stripe e a reserva: o banco recusa", async () => {
    estado.aoReservar = () => {
      estado.aoReservar = null;
      return reservar({ _pedido: PEDIDO_2, _pagamento: "pi_2", _valor_cents: 3000 });
    };
    expect((await parte()).mensagem).toContain("em andamento");
    expect(estado.estornos).toHaveLength(0);
  });

  it("acima do que resta, e em período antigo com 'encerrar agora': recusa", async () => {
    expect((await devolver({ valorCentavos: 9901, valorDigitado: "99,01" })).mensagem).toContain(
      "passa do que ainda pode",
    );
    expect((await devolver({ fatura: "in_1", escolha: "encerrar" })).resultado).toBe("recusada");
    expect(estado.pedidosDeEstorno).toBe(0);
  });

  it("fatura de outro estabelecimento ou em outra moeda: recusa", async () => {
    expect((await devolver({ shopId: OUTRA })).mensagem).toContain("não é deste");
    estado.faturas[1]!.currency = "usd";
    expect((await devolver()).mensagem).toContain("reais");
    expect(estado.pedidosDeEstorno).toBe(0);
  });
});

describe("contestação", () => {
  const contestar = (status: string) => {
    estado.cobrancas[1]!.disputed = true;
    estado.contestacoes = [{ id: "dp_1", charge: "ch_2", status, amount: 9900 }];
  };

  it("aberta ou perdida impede; ganha, não", async () => {
    contestar("under_review");
    expect((await devolver()).mensagem).toContain("Contestada");
    contestar("lost");
    expect((await devolver()).mensagem).toContain("Contestada");
    contestar("won");
    expect((await devolver()).resultado).toBe("devolvida");
  });

  it("aberta entre a conferência e a reserva: não envia, e o pedido fica como não feito", async () => {
    estado.aoReservar = () => contestar("needs_response");
    expect((await devolver()).resultado).toBe("recusada");
    expect(estado.pedidosDeEstorno).toBe(0);
    expect(devolucoes()[0]).toMatchObject({ situacao: "falhou", erro: "contestacao" });
    expect(auditoria().map((a) => a.action)).toEqual([
      "shop.plan_refund",
      "shop.plan_refund_failed",
    ]);
  });
});

describe("o que acontece com o plano", () => {
  it("tudo com 'manter': o plano segue, mesmo com o aviso de estorno total repetido", async () => {
    expect((await devolver()).resultado).toBe("devolvida");
    for (let i = 0; i < 3; i++) await avisar("charge.refunded", estado.cobrancas[1]);
    expect(estado.sub.status).toBe("active");
    expect(loja().plan_status).toBe("active");
    expect(estado.emails).toHaveLength(1);
    expect(estado.emails[0]!.to).toBe("ana@exemplo.test");
    expect(estado.emails[0]!.text).toMatch(/R\$\s99,00/);
    expect(estado.emails[0]!.text).toContain("O prazo depende do banco do cartão");
    expect(estado.emails[0]!.text).toContain("Nada muda no seu plano");
  });

  it("'encerrar': acaba na Stripe e aqui, e o aviso diz o que continua", async () => {
    expect((await parte({ escolha: "encerrar" })).resultado).toBe("devolvida");
    expect(estado.sub.status).toBe("canceled");
    expect(loja().plan_status).toBe("canceled");
    expect(estado.emails[0]!.text).toContain("atender os horários já marcados");
    expect(estado.pushes).toEqual([`/escolher-contexto?loja=${LOJA}&tela=assinaturas`]);
  });

  it("o estabelecimento já foi excluído: o aviso sai e abre o início do aplicativo", async () => {
    estado.cancelarFalha = true;
    await parte({ escolha: "encerrar" });
    estado.cancelarFalha = false;
    devolucoes()[0]!.shop_id = null;
    await conferir();
    expect(estado.emails).toHaveLength(1);
    expect(estado.pushes).toEqual(["/app"]);
  });

  it("'fim do período': só desliga a renovação", async () => {
    await parte({ escolha: "fim_do_periodo" });
    expect(estado.sub).toMatchObject({ status: "active", cancel_at_period_end: true });
    expect(loja().plan_status).toBe("active");
    expect(estado.emails[0]!.text).toContain("não renova");
  });

  it("queda entre devolver e encerrar: a tela diz o que falta e a rotina termina, sem devolver de novo", async () => {
    estado.cancelarFalha = true;
    expect((await parte({ escolha: "encerrar" })).resultado).toBe("falta_o_plano");
    expect((await ler()).devolucoes[0]!.oQueFazer).toContain("falta encerrar o plano");
    expect(estado.emails).toHaveLength(0);
    expect(await conferir()).toMatchObject({ pendentes: 1 });
    estado.cancelarFalha = false;
    expect(await conferir()).toMatchObject({ pendentes: 0, falhas: 0 });
    expect(estado.sub.status).toBe("canceled");
    expect(estado.estornos).toHaveLength(1);
    expect(estado.emails).toHaveLength(1);
    expect(await conferir()).toMatchObject({ conferidas: 0 });
  });

  it("aviso repetido depois de uma queda: o painel não a reconhece, a devolução é conferida uma vez por aviso e nada sai de novo", async () => {
    const { registrarEstornoDoPainel } = await import("@/lib/financeiro/estorno-do-painel.server");
    const { tratarAvisoDeEstorno } =
      await import("@/lib/financeiro/billing/devolucao-do-plano.server");
    const painel = vi.mocked(registrarEstornoDoPainel).mockClear();
    const daqui = vi.mocked(tratarAvisoDeEstorno).mockClear();
    estado.erroAoDevolver = () => {
      throw foraDoAr();
    };
    expect((await parte({ escolha: "encerrar" })).resultado).toBe("em_conferencia");
    expect(estado.sub.status).toBe("active");

    let depoisDoPrimeiro: Linha | undefined;
    for (let vez = 1; vez <= 3; vez++) {
      await avisar("refund.updated", estado.estornos[0]);
      expect(painel).toHaveBeenCalledTimes(vez);
      await expect(painel.mock.results.at(-1)!.value).resolves.toBe(false);
      expect(daqui).toHaveBeenCalledTimes(vez);
      depoisDoPrimeiro ??= { ...devolucoes()[0]! };
    }
    expect(devolucoes()).toEqual([depoisDoPrimeiro]);
    expect(depoisDoPrimeiro).toMatchObject({ situacao: "devolvida", aviso: "enviado" });
    expect(estado.sub.status).toBe("canceled");
    expect(estado.pedidosDeEstorno).toBe(1);
    expect(estado.estornos).toHaveLength(1);
    expect(estado.emails).toHaveLength(1);
  });

  it("em processamento: o plano espera a confirmação da Stripe", async () => {
    estado.situacaoDoEstorno = "pending";
    expect((await devolver({ escolha: "encerrar" })).resultado).toBe("em_andamento");
    await avisar("charge.refunded", estado.cobrancas[1]);
    expect(estado.sub.status).toBe("active");
    expect(estado.emails).toHaveLength(0);
    estado.estornos[0]!.status = "succeeded";
    await avisar("refund.updated", estado.estornos[0]);
    expect(estado.sub.status).toBe("canceled");
    expect(estado.emails).toHaveLength(1);
    // aviso antigo, fora de ordem: a consulta à Stripe manda
    await avisar("refund.created", { ...estado.estornos[0], status: "pending" });
    expect(devolucoes()[0]!.situacao).toBe("devolvida");
  });
});

describe("devolução feita direto na Stripe", () => {
  it("total sem reserva encerra, como antes", async () => {
    estornar("pi_2", 9900);
    await avisar("charge.refunded", estado.cobrancas[1]);
    expect(estado.sub.status).toBe("canceled");
    expect(devolucoes()).toHaveLength(0);
  });

  it("marca falsa, sem reserva no banco, não segura o plano", async () => {
    estornar("pi_2", 9900, { brizu_devolucao_plano: PEDIDO });
    await avisar("charge.refunded", estado.cobrancas[1]);
    expect(estado.sub.status).toBe("canceled");
  });

  it("marca de uma reserva de outro valor não vale", async () => {
    await parte();
    estornar("pi_2", 6900, { brizu_devolucao_plano: PEDIDO });
    await avisar("charge.refunded", estado.cobrancas[1]);
    expect(estado.sub.status).toBe("canceled");
  });

  it("parte por aqui com 'manter' e o resto pela Stripe: completou o total, encerra", async () => {
    await parte();
    expect(estado.sub.status).toBe("active");
    estornar("pi_2", 6900);
    await avisar("charge.refunded", estado.cobrancas[1]);
    expect(estado.sub.status).toBe("canceled");
  });
});

describe("sem resposta e falha", () => {
  it("a Stripe devolveu e a resposta se perdeu: em conferência, e a rotina descobre sem criar outra", async () => {
    estado.erroAoDevolver = () => {
      throw Object.assign(new Error("rede"), { type: "StripeConnectionError" });
    };
    expect((await devolver()).resultado).toBe("em_conferencia");
    expect((await devolver()).resultado).toBe("em_conferencia");
    expect(estado.pedidosDeEstorno).toBe(1);
    await conferir();
    expect(devolucoes()[0]).toMatchObject({ situacao: "devolvida", id_na_stripe: "re_1" });
    expect(estado.pedidosDeEstorno).toBe(1);
  });

  it("o pedido não chegou à Stripe: só depois de 10 minutos vira 'não foi feita'", async () => {
    estado.erroAoDevolver = () => {
      estado.estornos.pop();
      throw Object.assign(new Error("rede"), { type: "StripeConnectionError" });
    };
    await devolver();
    expect(await conferir()).toMatchObject({ pendentes: 1 });
    expect(devolucoes()[0]!.situacao).toBe("reservada");
    envelhecer(11);
    await conferir();
    expect(devolucoes()[0]).toMatchObject({ situacao: "falhou", erro: "nao_criada" });
    expect((await ler()).devolucoes[0]!.oQueFazer).toContain("não chegou à Stripe");
  });

  it("a consulta à Stripe falha: a reserva não é solta, por mais velha que seja, e pedido novo não entra", async () => {
    estado.erroAoDevolver = () => {
      estado.estornos.pop();
      Object.assign(estado.cobrancas[1]!, { amount_refunded: 0, refunded: false });
      throw foraDoAr();
    };
    await devolver();
    envelhecer(60 * 24);
    estado.consultaFalha = "estornos";
    expect(await conferir()).toMatchObject({ conferidas: 0, falhas: 1 });
    expect(devolucoes()[0]).toMatchObject({ situacao: "reservada", erro: null });
    expect((await devolver({ pedido: PEDIDO_2 })).mensagem).toContain("em andamento");
    expect(estado.pedidosDeEstorno).toBe(1);
  });

  it("a Stripe recusa e a consulta seguinte falha: fica em conferência, não solta", async () => {
    estado.erroAoDevolver = () => {
      estado.consultaFalha = "estornos";
      throw Object.assign(new Error("recusado"), {
        type: "StripeInvalidRequestError",
        statusCode: 400,
      });
    };
    expect((await devolver()).resultado).toBe("em_conferencia");
    expect(devolucoes()[0]!.situacao).toBe("reservada");
  });

  it("a releitura do que já foi devolvido falha: o pedido novo não reserva nem envia nada", async () => {
    estado.consultaFalha = "pagamento";
    await expect(devolver()).rejects.toThrow();
    expect(devolucoes()).toHaveLength(0);
    expect(estado.pedidosDeEstorno).toBe(0);
  });

  it("a Stripe recusa: diz por quê, e libera um pedido novo", async () => {
    estado.erroAoDevolver = () => {
      const e = estado.estornos.pop()!;
      Object.assign(estado.cobrancas[1]!, { amount_refunded: 0, refunded: false });
      estado.chaves.clear();
      throw Object.assign(new Error(`recusado ${String(e.id)}`), {
        type: "StripeInvalidRequestError",
        statusCode: 400,
        code: "balance_insufficient",
      });
    };
    expect((await devolver()).mensagem).toContain("Falta saldo");
    estado.erroAoDevolver = null;
    expect((await devolver({ pedido: PEDIDO_2 })).resultado).toBe("devolvida");
  });

  it("falha depois de aceita: o registro muda e a plataforma é avisada uma vez", async () => {
    await devolver();
    Object.assign(estado.estornos[0]!, {
      status: "failed",
      failure_reason: "expired_or_canceled_card",
    });
    await avisar("refund.failed", estado.estornos[0]);
    await avisar("refund.updated", estado.estornos[0]);
    expect(devolucoes()[0]).toMatchObject({ situacao: "falhou" });
    const daEquipe = estado.emails.filter((e) => e.to === "equipe@exemplo.test");
    expect(daEquipe).toHaveLength(1);
    expect(daEquipe[0]!.text).toContain("não chegou a quem pagou");
    // quem tinha lido "Devolvemos" recebe a correção, uma vez
    const daDona = estado.emails.filter((e) => e.to === "ana@exemplo.test");
    expect(daDona).toHaveLength(2);
    expect(daDona[1]!.text).toContain("o valor não voltou para você");
    expect((await ler()).devolucoes[0]!.oQueFazer).toContain("não aceita mais devolução");
  });
});

describe("a tela lê", () => {
  it("a consulta é registrada antes da leitura, com quem e onde", async () => {
    vi.mocked(lerMensalidades).mockClear();
    await ler();
    const consultas = () =>
      estado.sb!.chamadasRpc.filter((c) => c.nome === "brizu_suporte_consultou_cobranca");
    expect(consultas()).toMatchObject([{ args: { _shop_id: LOJA, _ator: "equipe" } }]);
    expect(lerMensalidades).toHaveBeenCalledTimes(1);
    expect(estado.lidasNoRegistro).toBe(0);
    // quem não é da plataforma não lê, nem deixa registro de consulta
    estado.papel = false;
    await expect(ler()).rejects.toThrow("Forbidden");
    expect(consultas()).toHaveLength(1);
  });

  it("ATAQUE: sem o registro da consulta, nada é lido", async () => {
    vi.mocked(lerMensalidades).mockClear();
    estado.registroFora = true;
    await expect(ler()).rejects.toThrow("não foram lidas");
    expect(lerMensalidades).not.toHaveBeenCalled();
  });

  it("horários futuros que valem, período de agora, escolhas de cada fatura e saldo", async () => {
    await parte();
    const r = await ler();
    expect(r.horariosFuturos).toBe(1);
    expect(r.faturas.map((f) => [f.id, f.atual, f.escolhas, f.devolvidoCentavos])).toEqual([
      ["in_2", true, ["encerrar", "fim_do_periodo", "manter"], 3000],
      ["in_1", false, ["fim_do_periodo", "manter"], 0],
    ]);
    expect(r.devolucoes[0]).toMatchObject({ valorCentavos: 3000, situacao: "devolvida" });
    expect(JSON.stringify(r)).not.toContain("pi_2");
  });

  it("assinatura já encerrada: só 'manter'", async () => {
    estado.sub.status = "canceled";
    expect((await ler()).faturas.map((f) => f.escolhas)).toEqual([["manter"], ["manter"]]);
  });

  it("Pix da Woovi devolvido em parte aparece com o total, sem repetir", async () => {
    (estado.sb!.tabelas.pix_charges as Linha[]).push({
      id: "pix-1",
      shop_id: LOJA,
      status: "paid",
      amount_cents: 9900,
      paid_at: new Date().toISOString(),
    });
    const { registrarPixEmParte } =
      await import("@/lib/financeiro/billing/aviso-pagamento-desfeito.server");
    await registrarPixEmParte(LOJA, "pix-1", { devolvido: 2000, pago: 9900 });
    await registrarPixEmParte(LOJA, "pix-1", { devolvido: 5000, pago: 9900 });
    expect(estado.sb!.tabelas.payment_provider_events).toHaveLength(1);
    expect((await ler()).pixDaWoovi).toMatchObject([{ id: "pix-1", devolvidoCentavos: 5000 }]);
    expect(estado.emails).toHaveLength(0);
    expect(loja().plan_status).toBe("active");
  });
});
