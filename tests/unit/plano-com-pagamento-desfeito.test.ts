/**
 * O pagamento do plano voltou para quem pagou (estorno ou contestação): o acesso cai na hora, a assinatura acaba na
 * Stripe e nada disso depende da ordem ou da repetição dos avisos. A Stripe e a Woovi são falsas, em memória; do
 * webhook até a gravação o código é o de verdade.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { makeSupabaseMock, type TableFixtures } from "../setup/supabase-mock";

type Linha = Record<string, unknown>;
type Assinatura = { id: string; status: string; customer: string; created: number } & Linha;
type Fatura = {
  id: string;
  created: number;
  pi: string;
  parent: { subscription_details: { subscription: string } };
  lines: { data: Array<{ period: { start: number; end: number } }> };
} & Linha;
type Cobranca = {
  id: string;
  customer: string | null;
  payment_intent: string;
  refunded: boolean;
  amount_refunded: number;
  disputed: boolean;
} & Linha;
type Contestacao = { id: string; charge: string; status: string } & Linha;
const DIA = 86_400;
const AGORA = Math.floor(Date.now() / 1000);

const estado = vi.hoisted(() => ({
  sb: null as null | ReturnType<typeof import("../setup/supabase-mock").makeSupabaseMock>,
  evento: null as unknown,
  assinaturas: [] as Assinatura[],
  faturas: [] as Fatura[],
  cobrancas: [] as Cobranca[],
  contestacoes: [] as Contestacao[],
  canceladas: [] as string[],
  cancelarFalha: false,
  respostaPerdida: false,
  consultaFalha: false,
  emails: [] as Array<{ to: string; subject: string; text: string }>,
  emailFalha: false,
  pushFalha: false,
  pushes: [] as Array<{ para: string; url?: string }>,
  estornadaEm: {} as Record<string, number>,
  conferirPerdidas: (() => []) as (a: Record<string, unknown>) => Record<string, unknown>[],
}));

const pagina = <T>(itens: T[]) => ({
  async *[Symbol.asyncIterator]() {
    if (estado.consultaFalha)
      throw Object.assign(new Error("rede"), { type: "StripeConnectionError" });
    yield* itens;
  },
});

vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => (options: unknown) => ({ options }),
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
    if (estado.emailFalha) return { ok: false };
    estado.emails.push(m);
    return { ok: true };
  },
}));
vi.mock("@/lib/infra/push.server", () => ({
  sendPushToUser: async (para: string, { url }: { url?: string }) => {
    if (estado.pushFalha) throw new Error("push_delivery_partial_or_unknown");
    estado.pushes.push({ para, url });
    return { sent: 0 };
  },
}));
vi.mock("@/lib/financeiro/stripe.server", async (orig) => ({
  ...(await orig<typeof import("@/lib/financeiro/stripe.server")>()),
  verifyWebhook: async () => estado.evento,
  createStripeClient: () => ({
    subscriptions: {
      retrieve: async (id: string) => {
        const s = estado.assinaturas.find((a) => a.id === id);
        if (!s) throw Object.assign(new Error("sumiu"), { code: "resource_missing" });
        return { ...s };
      },
      list: (p: { customer?: string; status: string }) =>
        pagina(
          estado.assinaturas.filter(
            (s) =>
              (!p.customer || s.customer === p.customer) &&
              (p.status === "all" || s.status === p.status),
          ),
        ),
      cancel: async (id: string) => {
        if (estado.cancelarFalha) {
          throw Object.assign(new Error("fora do ar"), { type: "StripeConnectionError" });
        }
        estado.canceladas.push(id);
        const s = estado.assinaturas.find((a) => a.id === id)!;
        s.status = "canceled";
        if (estado.respostaPerdida) {
          throw Object.assign(new Error("sem resposta"), { type: "StripeConnectionError" });
        }
        return s;
      },
    },
    charges: {
      list: (p: { customer: string }) =>
        pagina(estado.cobrancas.filter((c) => c.customer === p.customer)),
      retrieve: async (id: string) => estado.cobrancas.find((c) => c.id === id),
    },
    invoices: {
      list: (p: { subscription: string }) =>
        pagina(
          estado.faturas
            .filter((f) => f.parent.subscription_details.subscription === p.subscription)
            .sort((a, b) => b.created - a.created),
        ),
    },
    invoicePayments: {
      list: (p: { invoice?: string; payment?: { payment_intent: string } }) =>
        pagina(
          estado.faturas
            .filter((f) => (p.invoice ? f.id === p.invoice : f.pi === p.payment!.payment_intent))
            .map((f) => ({ invoice: f, payment: { payment_intent: f.pi } })),
        ),
    },
    paymentIntents: { retrieve: async (id: string) => ({ id, metadata: {} }) },
    disputes: {
      retrieve: async (id: string) => ({ ...estado.contestacoes.find((d) => d.id === id) }),
      list: (p: { charge?: string; created?: { gte: number }; expand?: string[] }) =>
        pagina(
          estado.contestacoes
            .filter(
              (d) =>
                (!p.charge || d.charge === p.charge) &&
                (d.created as number) >= (p.created?.gte ?? 0),
            )
            .map((d) =>
              p.expand?.includes("data.charge") ? { ...d, charge: cobranca(d.charge) } : d,
            ),
        ),
    },
    refunds: {
      list: (p: { charge?: string; created?: { gte: number }; expand?: string[] }) =>
        pagina(
          estado.cobrancas
            .filter((c) => c.amount_refunded > 0 && (!p.charge || c.id === p.charge))
            .filter((c) => (estado.estornadaEm[c.id] ?? Infinity) >= (p.created?.gte ?? 0))
            .map((c) => ({
              id: `re_${c.id}`,
              charge: p.expand?.includes("data.charge") ? c : c.id,
              metadata: {},
            })),
        ),
      retrieve: async (id: string) => ({
        id,
        metadata: {},
        payment_intent: estado.cobrancas.find((c) => `re_${c.id}` === id)?.payment_intent,
      }),
    },
  }),
}));

/** Uma assinatura com as faturas pagas, da mais antiga para a de agora; cada uma com a sua cobrança. */
function assinar(id: string, de: { loja: string; dona: string; meses?: number; criada?: number }) {
  const meses = de.meses ?? 1;
  estado.assinaturas.push({
    id,
    status: "active",
    customer: `cus_${de.dona}`,
    created: de.criada ?? AGORA - meses * 30 * DIA,
    cancel_at_period_end: false,
    metadata: { shop_id: de.loja, userId: de.dona },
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
  });
  for (let m = 0; m < meses; m++) {
    const paga = AGORA - 10 * DIA - (meses - 1 - m) * 30 * DIA;
    estado.faturas.push({
      id: `in_${id}_${m}`,
      created: paga,
      amount_paid: 9900,
      pi: `pi_${id}_${m}`,
      status_transitions: { paid_at: paga },
      parent: { subscription_details: { subscription: id } },
      lines: { data: [{ period: { start: paga, end: paga + 30 * DIA } }] },
    });
    estado.cobrancas.push({
      object: "charge",
      id: `ch_${id}_${m}`,
      customer: `cus_${de.dona}`,
      payment_intent: `pi_${id}_${m}`,
      refunded: false,
      amount_refunded: 0,
      disputed: false,
    });
  }
}

const cobranca = (id: string) => estado.cobrancas.find((c) => c.id === id)!;
const estornar = (id: string, valor = 9900) =>
  Object.assign(cobranca(id), { amount_refunded: valor, refunded: valor >= 9900 });
function contestar(id: string, status: string, criada = AGORA - DIA) {
  cobranca(id).disputed = true;
  const atual = estado.contestacoes.find((d) => d.charge === id);
  if (atual) atual.status = status;
  else {
    estado.contestacoes.push({
      object: "dispute",
      id: `dp_${id}`,
      charge: id,
      status,
      created: criada,
      amount: 9900,
      payment_intent: cobranca(id).payment_intent,
    });
  }
}

const shops = () => estado.sb!.tabelas.shops as Linha[];
const loja = (id = "loja-1") => shops().find((l) => l.id === id)!;
const registros = () => (estado.sb!.tabelas.payment_provider_events ?? []) as Linha[];
const espelho = (id: string) =>
  (estado.sb!.tabelas.stripe_subscriptions as Linha[]).find((s) => s.stripe_subscription_id === id);

/** O que o banco faz em brizu_gravar_estado_assinatura no que interessa aqui: versão e origem. */
function gravarEstado(a: Linha) {
  const s = loja(a._shop_id as string);
  const recusa = { gravado: false, vencimento: null };
  if (a._versao && s.plan_estado_versao && (s.plan_estado_versao as string) > (a._versao as string))
    return [recusa];
  const emDia =
    ["active", "trialing"].includes(s.plan_status as string) &&
    Date.parse(s.plan_expires_at as string) > Date.now();
  if (a._rebaixar_so_da_origem && emDia && s.plan_origem !== a._rebaixar_so_da_origem)
    return [recusa];
  if (
    a._esperado_status &&
    (s.plan_status !== a._esperado_status || s.plan_expires_at !== a._esperado_vencimento)
  )
    return [recusa];
  Object.assign(s, {
    plan: a._plan,
    plan_status: a._status,
    plan_cycle: a._cycle,
    plan_expires_at: a._fim_periodo ?? s.plan_expires_at,
    plan_origem: a._origem,
    plan_estado_versao: a._versao ?? s.plan_estado_versao,
  });
  return [{ gravado: true, vencimento: s.plan_expires_at }];
}

function banco(extra: TableFixtures = {}) {
  estado.sb = makeSupabaseMock(
    {
      shops: [novaLoja("loja-1", "ana")],
      stripe_subscriptions: [],
      payment_provider_events: [],
      integration_logs: [],
      customer_payments: [],
      pix_charges: [],
      brizu_devolucoes_do_plano: [],
      user_roles: [{ user_id: "equipe", role: "super_admin" }],
      ...extra,
    },
    {
      gravar: true,
      unicas: { payment_provider_events: ["provider", "event_id"] },
      padroes: {
        payment_provider_events: { received_at: new Date().toISOString() },
      },
      rpc: {
        brizu_gravar_estado_assinatura: (a: unknown) => gravarEstado(a as Linha),
        brizu_tomar_ativacao_pix: () => true,
        brizu_renovar_ativacao_pix: () => true,
        brizu_soltar_ativacao_pix: () => true,
        brizu_liberar_meio: () => true,
        // o banco não acha a cobrança do plano entre as do cliente final
        brizu_registrar_contestacao: () => [],
        brizu_registrar_estorno_do_painel: () => [],
        brizu_conferir_contestacoes_perdidas: (a: unknown) => estado.conferirPerdidas(a as Linha),
        brizu_reabrir_cobranca_a_encerrar: (a: unknown) =>
          (a as { _anterior: string })._anterior === "antiga",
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
}

function novaLoja(id: string, dona: string, plano: Linha = {}): Linha {
  return {
    id,
    name: "Salão da Ana",
    owner_id: dona,
    plan: "pro",
    plan_status: "active",
    plan_cycle: "monthly",
    plan_expires_at: new Date((AGORA + 20 * DIA) * 1000).toISOString(),
    plan_origem: "stripe",
    plan_estado_versao: null,
    ...plano,
  };
}

async function avisar(type: string, object: unknown) {
  estado.evento = { id: `evt_${Math.random()}`, type, data: { object } };
  const { Route } = await import("@/routes/webhook/stripe");
  const POST = (
    Route as unknown as {
      options: { server: { handlers: { POST: (a: { request: Request }) => Promise<Response> } } };
    }
  ).options.server.handlers.POST;
  return POST({
    request: new Request("https://brizu.test/webhook/stripe?env=sandbox", {
      method: "POST",
      body: "{}",
    }),
  });
}
const avisarEstorno = (id: string) => avisar("charge.refunded", cobranca(id));
const avisarContestacao = (id: string, tipo = "created") =>
  avisar(
    `charge.dispute.${tipo}`,
    estado.contestacoes.find((d) => d.charge === id),
  );
const conferir = async () => {
  const m = await import("@/lib/financeiro/billing/conferencia-assinaturas.server");
  return m.conferirAssinaturas();
};

beforeEach(() => {
  vi.stubEnv("STRIPE_ENV", "sandbox");
  vi.stubEnv("WOOVI_APP_ID", "teste");
  Object.assign(estado, {
    assinaturas: [],
    faturas: [],
    cobrancas: [],
    contestacoes: [],
    canceladas: [],
    cancelarFalha: false,
    respostaPerdida: false,
    consultaFalha: false,
    emails: [],
    emailFalha: false,
    pushFalha: false,
    pushes: [],
    estornadaEm: {},
    conferirPerdidas: () => [],
  });
  banco();
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

await import("@/routes/webhook/stripe");
await import("@/lib/financeiro/billing.server");

describe("cartão: estorno", () => {
  it("total do período de agora: o acesso cai, a assinatura acaba na Stripe e a responsável é avisada", async () => {
    assinar("sub_1", { loja: "loja-1", dona: "ana" });
    estornar("ch_sub_1_0");
    expect((await avisarEstorno("ch_sub_1_0")).status).toBe(200);
    expect(loja().plan_status).toBe("canceled");
    expect(estado.canceladas).toEqual(["sub_1"]);
    expect(espelho("sub_1")!.status).toBe("canceled");
    expect(registros()).toMatchObject([
      { event_type: "estorno_total", shop_id: "loja-1", processing_status: "processed" },
    ]);
    expect(estado.emails).toHaveLength(1);
    expect(estado.emails[0]).toMatchObject({ to: "ana@exemplo.test" });
    expect(estado.emails[0]!.text).toContain("/planos");
  });

  it("parcial: nada muda", async () => {
    assinar("sub_1", { loja: "loja-1", dona: "ana" });
    estornar("ch_sub_1_0", 5000);
    await avisarEstorno("ch_sub_1_0");
    expect(loja().plan_status).toBe("active");
    expect(estado.canceladas).toEqual([]);
    expect(registros()).toEqual([]);
  });

  it("total de fatura antiga, com o período de agora pago: nada muda", async () => {
    assinar("sub_1", { loja: "loja-1", dona: "ana", meses: 3 });
    estornar("ch_sub_1_0");
    await avisarEstorno("ch_sub_1_0");
    expect(loja().plan_status).toBe("active");
    expect(estado.canceladas).toEqual([]);
  });

  it("total do mês passado com a fatura de agora em aberto: não é o período de agora, nada muda", async () => {
    assinar("sub_1", { loja: "loja-1", dona: "ana" });
    estado.faturas[0]!.lines.data[0]!.period.end = AGORA - DIA;
    estornar("ch_sub_1_0");
    await avisarEstorno("ch_sub_1_0");
    expect(loja().plan_status).toBe("active");
    expect(estado.canceladas).toEqual([]);
  });

  it("o mesmo aviso repetido: um cancelamento, um registro e um e-mail", async () => {
    assinar("sub_1", { loja: "loja-1", dona: "ana" });
    estornar("ch_sub_1_0");
    for (let i = 0; i < 3; i++) await avisarEstorno("ch_sub_1_0");
    expect(estado.canceladas).toEqual(["sub_1"]);
    expect(registros()).toHaveLength(1);
    expect(estado.emails).toHaveLength(1);
  });

  it("aviso de pagamento que chega depois do estorno não devolve o acesso", async () => {
    assinar("sub_1", { loja: "loja-1", dona: "ana" });
    estornar("ch_sub_1_0");
    estado.cancelarFalha = true;
    await avisarEstorno("ch_sub_1_0");
    expect(loja().plan_status).toBe("unpaid");
    await avisar("invoice.payment_succeeded", {
      parent: { subscription_details: { subscription: "sub_1" } },
    });
    expect(loja().plan_status).toBe("unpaid");
  });

  it("a Stripe não confirma o cancelamento: acesso restrito, pendência visível, e a conferência termina", async () => {
    assinar("sub_1", { loja: "loja-1", dona: "ana" });
    estornar("ch_sub_1_0");
    estado.cancelarFalha = true;
    expect((await avisarEstorno("ch_sub_1_0")).status).toBe(400);
    expect(loja().plan_status).toBe("unpaid");
    expect(espelho("sub_1")!.status).toBe("unpaid");
    expect(registros()).toMatchObject([
      { processing_status: "failed", processing_error: "StripeConnectionError" },
    ]);
    expect((await conferir()).falhas).toBe(1);
    estado.cancelarFalha = false;
    expect(await conferir()).toMatchObject({ sincronizadas: 1, falhas: 0 });
    expect(estado.canceladas).toEqual(["sub_1"]);
    expect(registros()).toMatchObject([{ processing_status: "processed", processing_error: null }]);
    expect(estado.emails).toHaveLength(1);
  });

  it("a Stripe cancelou, mas a resposta se perdeu: a conferência diária baixa a pendência", async () => {
    assinar("sub_1", { loja: "loja-1", dona: "ana" });
    estornar("ch_sub_1_0");
    estado.respostaPerdida = true;
    await avisarEstorno("ch_sub_1_0");
    expect(registros()).toMatchObject([{ processing_status: "failed" }]);
    await conferir();
    expect(registros()).toMatchObject([{ processing_status: "processed", processing_error: null }]);
    expect(estado.canceladas).toEqual(["sub_1"]);
    expect(loja().plan_status).toBe("canceled");
  });

  it("já contratou outra: só a assinatura estornada acaba, e o acesso fica", async () => {
    assinar("sub_velha", { loja: "loja-1", dona: "ana", criada: AGORA - 40 * DIA });
    assinar("sub_nova", { loja: "loja-1", dona: "ana", criada: AGORA - 2 * DIA });
    estornar("ch_sub_velha_0");
    await avisarEstorno("ch_sub_velha_0");
    expect(estado.canceladas).toEqual(["sub_velha"]);
    expect(loja().plan_status).toBe("active");
    expect(estado.emails).toEqual([]);
  });

  it("as duas estornadas: uma não segura o acesso da outra", async () => {
    assinar("sub_velha", { loja: "loja-1", dona: "ana", criada: AGORA - 40 * DIA });
    assinar("sub_nova", { loja: "loja-1", dona: "ana", criada: AGORA - 2 * DIA });
    estornar("ch_sub_velha_0");
    estornar("ch_sub_nova_0");
    await avisarEstorno("ch_sub_velha_0");
    expect(["unpaid", "canceled"]).toContain(loja().plan_status);
  });

  it("Pix em dia cobre o plano: o estorno no cartão não corta o que o Pix pagou", async () => {
    banco({ shops: [novaLoja("loja-1", "ana", { plan_origem: "woovi" })] });
    assinar("sub_1", { loja: "loja-1", dona: "ana" });
    estornar("ch_sub_1_0");
    await avisarEstorno("ch_sub_1_0");
    expect(loja()).toMatchObject({ plan_status: "active", plan_origem: "woovi" });
    expect(estado.canceladas).toEqual(["sub_1"]);
    expect(estado.emails).toEqual([]);
  });

  it("cobrança que não é de assinatura (cliente final) não mexe em plano nenhum", async () => {
    assinar("sub_1", { loja: "loja-1", dona: "ana" });
    estado.cobrancas.push({
      object: "charge",
      id: "ch_cliente",
      customer: null,
      payment_intent: "pi_cliente",
      refunded: true,
      amount_refunded: 9900,
      disputed: false,
    });
    expect((await avisarEstorno("ch_cliente")).status).toBe(200);
    expect(loja().plan_status).toBe("active");
    expect(espelho("sub_1")).toBeUndefined();
  });

  it("a consulta à Stripe falha: ninguém perde o acesso, e a Stripe reenvia", async () => {
    assinar("sub_1", { loja: "loja-1", dona: "ana" });
    estornar("ch_sub_1_0");
    estado.consultaFalha = true;
    expect((await avisarEstorno("ch_sub_1_0")).status).toBe(400);
    await expect(conferir()).rejects.toThrow();
    expect(loja().plan_status).toBe("active");
    expect(estado.canceladas).toEqual([]);
  });

  it("o e-mail não sai: não vira 'enviado', e a conferência diária manda depois", async () => {
    assinar("sub_1", { loja: "loja-1", dona: "ana" });
    estornar("ch_sub_1_0");
    estado.emailFalha = true;
    await avisarEstorno("ch_sub_1_0");
    expect((registros()[0]!.raw_payload as Linha).aviso).toBeUndefined();
    estado.emailFalha = false;
    await conferir();
    await conferir();
    expect(estado.emails).toHaveLength(1);
  });
});

describe("aviso à responsável", () => {
  it("o push sai para ela e abre a assinatura do estabelecimento certo", async () => {
    assinar("sub_1", { loja: "loja-1", dona: "ana" });
    estornar("ch_sub_1_0");
    await avisarEstorno("ch_sub_1_0");
    expect(estado.pushes).toEqual([
      { para: "ana", url: "/escolher-contexto?loja=loja-1&tela=assinaturas" },
    ]);
  });

  it("o push falha depois do e-mail enviado: o e-mail não se repete", async () => {
    assinar("sub_1", { loja: "loja-1", dona: "ana" });
    estornar("ch_sub_1_0");
    estado.pushFalha = true;
    await avisarEstorno("ch_sub_1_0");
    await conferir();
    expect(estado.emails).toHaveLength(1);
  });
});

describe("retomada de avisos", () => {
  it("mais casos do que cabe numa página: todas são avisadas, uma vez", async () => {
    const casos = Array.from({ length: 401 }, (_, i) => ({
      id: `r${String(i).padStart(3, "0")}`,
      provider: "plano_desfeito",
      event_id: `sub_${i}:in_${i}`,
      shop_id: "loja-1",
      processing_status: "processed",
      received_at: new Date().toISOString(),
      raw_payload: { motivo: "estorno_total", acessoCaiu: true },
    }));
    banco({ payment_provider_events: casos });
    const { retomarAvisos } =
      await import("@/lib/financeiro/billing/aviso-pagamento-desfeito.server");
    await retomarAvisos();
    await retomarAvisos();
    expect(estado.emails).toHaveLength(401);
  });
});

describe("cartão: contestação", () => {
  it.each(["needs_response", "under_review"])(
    "aberta (%s): restringe, sem cancelar; ganha devolve o acesso",
    async (situacao) => {
      assinar("sub_1", { loja: "loja-1", dona: "ana" });
      contestar("ch_sub_1_0", situacao);
      expect((await avisarContestacao("ch_sub_1_0")).status).toBe(200);
      expect(loja().plan_status).toBe("unpaid");
      expect(estado.canceladas).toEqual([]);
      expect(registros()).toMatchObject([{ processing_status: "received" }]);
      contestar("ch_sub_1_0", "won");
      await avisarContestacao("ch_sub_1_0", "closed");
      expect(loja().plan_status).toBe("active");
      expect(espelho("sub_1")!.status).toBe("active");
      expect(registros()).toMatchObject([{ processing_status: "skipped" }]);
    },
  );

  it("o aviso de abertura entregue depois de ganha não corta de novo", async () => {
    assinar("sub_1", { loja: "loja-1", dona: "ana" });
    contestar("ch_sub_1_0", "won");
    await avisarContestacao("ch_sub_1_0", "closed");
    await avisarContestacao("ch_sub_1_0", "created");
    expect(loja().plan_status).toBe("active");
  });

  it("perdida: cancela na Stripe e manda o segundo aviso", async () => {
    assinar("sub_1", { loja: "loja-1", dona: "ana" });
    contestar("ch_sub_1_0", "needs_response");
    await avisarContestacao("ch_sub_1_0");
    contestar("ch_sub_1_0", "lost");
    await avisarContestacao("ch_sub_1_0", "closed");
    expect(estado.canceladas).toEqual(["sub_1"]);
    expect(loja().plan_status).toBe("canceled");
    expect(estado.emails.map((e) => e.subject)).toEqual([
      "Sua assinatura do Brizu está pausada",
      "Sua assinatura do Brizu foi encerrada",
    ]);
  });

  it("cada aviso repetido, aberta e perdida: um cancelamento, um registro e um e-mail de cada", async () => {
    assinar("sub_1", { loja: "loja-1", dona: "ana" });
    for (const [situacao, tipo] of [
      ["needs_response", "created"],
      ["lost", "closed"],
    ]) {
      contestar("ch_sub_1_0", situacao);
      for (let i = 0; i < 3; i++) {
        expect((await avisarContestacao("ch_sub_1_0", tipo)).status).toBe(200);
      }
    }
    expect(estado.canceladas).toEqual(["sub_1"]);
    expect(registros()).toHaveLength(1);
    expect(estado.emails).toHaveLength(2);
    expect(loja().plan_status).toBe("canceled");
  });

  it.each([
    [["clinica"], "devolver valores aos pacientes"],
    [["clinica", "salao"], "devolver valores aos clientes"],
  ])("o e-mail à dona usa a palavra do ramo: %j", async (ramos, trecho) => {
    banco({ shops: [novaLoja("loja-1", "ana", { ramos })] });
    assinar("sub_1", { loja: "loja-1", dona: "ana" });
    contestar("ch_sub_1_0", "needs_response");
    await avisarContestacao("ch_sub_1_0");
    expect(estado.emails[0]!.text).toContain(trecho);
  });

  const daPlataforma = () => estado.emails.filter((e) => e.to === "equipe@exemplo.test");

  it("o banco reverte a perda depois do cancelamento: a plataforma é avisada uma vez, com o caminho", async () => {
    assinar("sub_1", { loja: "loja-1", dona: "ana" });
    contestar("ch_sub_1_0", "lost");
    await avisarContestacao("ch_sub_1_0", "closed");
    await conferir();
    expect(daPlataforma()).toEqual([]);
    contestar("ch_sub_1_0", "won");
    await conferir();
    await conferir();
    expect(daPlataforma()).toMatchObject([
      { subject: "Contestação revertida depois do cancelamento" },
    ]);
    expect(registros().map((r) => [r.event_type, r.processing_status])).toEqual([
      ["contestacao_perdida", "processed"],
      ["contestacao_revertida", "processed"],
    ]);
    expect(loja().plan_status).toBe("canceled");
  });

  it("a busca das revertidas falha: a dona ainda recebe o aviso pendente, e a rodada acusa a falha", async () => {
    assinar("sub_1", { loja: "loja-1", dona: "ana" });
    contestar("ch_sub_1_0", "lost");
    estado.emailFalha = true;
    await avisarContestacao("ch_sub_1_0", "closed");
    expect(estado.emails).toEqual([]);
    estado.emailFalha = false;
    contestar("ch_sub_1_0", "won");
    const from = estado.sb!.from;
    estado.sb!.from = ((tabela: string) => {
      const consulta = from(tabela);
      const eq = consulta.eq as (coluna: string, valor: unknown) => unknown;
      consulta.eq = (coluna: string, valor: unknown) => {
        if (valor === "contestacao_perdida") throw new Error("fora do ar");
        return eq(coluna, valor);
      };
      return consulta;
    }) as typeof from;
    expect((await conferir()).falhas).toBe(1);
    expect(estado.emails.map((e) => e.to)).toContain("ana@exemplo.test");
  });

  describe("assinatura nova depois de uma contestação perdida", () => {
    let pedidos: Linha[];
    beforeEach(async () => {
      banco({ shops: [novaLoja("loja-1", "ana"), novaLoja("loja-2", "outra")] });
      pedidos = [];
      estado.conferirPerdidas = (a) => (pedidos.push(a), []);
      assinar("sub_1", { loja: "loja-1", dona: "ana" });
      Object.assign(cobranca("ch_sub_1_0"), {
        payment_method_details: { card: { fingerprint: "impressao-1" } },
      });
      contestar("ch_sub_1_0", "lost");
      await avisarContestacao("ch_sub_1_0", "closed");
      assinar("sub_2", { loja: "loja-2", dona: "outra", criada: AGORA });
      estado.assinaturas[1]!.default_payment_method = { card: { fingerprint: "impressao-1" } };
      await avisar("customer.subscription.created", { id: "sub_2" });
      estado.emails = [];
    });

    it("leva ao banco a perda, com a assinatura que a pagou, e as novas, menos a que nunca foi paga", async () => {
      estado.assinaturas.push({
        ...estado.assinaturas[1]!,
        id: "sub_3",
        status: "incomplete_expired",
      });
      await conferir();
      expect(pedidos).toMatchObject([
        {
          _perdidas: [
            {
              contestacao: "dp_ch_sub_1_0",
              assinatura: "sub_1",
              cartao: "impressao-1",
              aberta_em: new Date((AGORA - DIA) * 1000).toISOString(),
            },
          ],
          _revertidas: [],
        },
      ]);
      const novas = pedidos[0]!._assinaturas as Linha[];
      expect(novas.map((a) => a.assinatura).sort()).toEqual(["sub_1", "sub_2"]);
      expect(novas.find((a) => a.assinatura === "sub_2")).toEqual({
        assinatura: "sub_2",
        cartao: "impressao-1",
        criada_em: new Date(AGORA * 1000).toISOString(),
      });
    });

    it("cancelada antes da conferência também vai", async () => {
      estado.assinaturas[1]!.status = "canceled";
      await conferir();
      expect(pedidos[0]!._assinaturas).toContainEqual(
        expect.objectContaining({ assinatura: "sub_2" }),
      );
    });

    it("a contestada revertida vai como revertida, e a do cliente final não entra", async () => {
      contestar("ch_sub_1_0", "won");
      estado.cobrancas.push({
        ...cobranca("ch_sub_1_0"),
        id: "ch_cliente",
        payment_intent: "pi_do_cliente_final",
      });
      contestar("ch_cliente", "lost");
      await conferir();
      expect(pedidos).toMatchObject([{ _perdidas: [], _revertidas: ["dp_ch_sub_1_0"] }]);
    });

    it.each([
      ["documento", "mesmo CNPJ ou CPF"],
      ["cartao", "mesmo cartão"],
    ])("ligada pelo %s: um aviso só à plataforma, e o plano novo segue", async (dado, texto) => {
      estado.conferirPerdidas = () => [{ assinatura: "sub_2", estabelecimento: "loja-2", dado }];
      await conferir();
      await conferir();
      expect(estado.emails).toMatchObject([
        {
          to: "equipe@exemplo.test",
          subject: "Assinatura nova ligada a uma contestação perdida",
          text: expect.stringContaining(texto),
        },
      ]);
      expect(loja("loja-2").plan_status).toBe("active");
      expect(estado.canceladas).toEqual(["sub_1"]);
    });

    it("a conferência das perdidas falha: a rodada acusa, e o resto dela segue", async () => {
      estado.conferirPerdidas = () => {
        throw new Error("fora do ar");
      };
      const r = await conferir();
      expect(r.falhas).toBe(1);
      expect(espelho("sub_2")!.status).toBe("active");
    });
  });

  it("contestação ganha sem ter cancelado nada não gera alerta", async () => {
    assinar("sub_1", { loja: "loja-1", dona: "ana" });
    contestar("ch_sub_1_0", "needs_response");
    await avisarContestacao("ch_sub_1_0");
    contestar("ch_sub_1_0", "won");
    await conferir();
    expect(daPlataforma()).toEqual([]);
    expect(loja().plan_status).toBe("active");
  });

  it.each([
    ["aberta antes de o período de agora ser pago", AGORA - 40 * DIA],
    ["aberta depois", AGORA - 2 * DIA],
  ])(
    "de período anterior, %s, com o de agora pago: pausa, e perdida devolve o acesso sem cancelar",
    async (_nome, criada) => {
      assinar("sub_1", { loja: "loja-1", dona: "ana", meses: 3 });
      contestar("ch_sub_1_0", "needs_response", criada);
      await avisarContestacao("ch_sub_1_0");
      expect(loja().plan_status).toBe("unpaid");
      contestar("ch_sub_1_0", "lost");
      for (let i = 0; i < 3; i++) await avisarContestacao("ch_sub_1_0", "closed");
      await conferir();
      expect(loja().plan_status).toBe("active");
      expect(estado.canceladas).toEqual([]);
      expect(registros()).toMatchObject([
        {
          event_type: "perda_de_periodo_anterior",
          processing_status: "processed",
          raw_payload: { perda: { valor: 9900 } },
        },
      ]);
      expect(daPlataforma()).toHaveLength(1);
      expect(daPlataforma()[0]!.text).toMatch(
        /R\$\s99,00, período de \d\d\/\d\d\/\d{4} a \d\d\/\d\d\/\d{4}/,
      );
    },
  );

  describe("perdida de período anterior, com o débito da renovação em processamento", () => {
    beforeEach(async () => {
      assinar("sub_1", { loja: "loja-1", dona: "ana" });
      estado.faturas[0]!.lines.data[0]!.period.end = AGORA - DIA;
      contestar("ch_sub_1_0", "lost");
      await avisarContestacao("ch_sub_1_0", "closed");
      expect(loja().plan_status).toBe("active");
      expect(estado.canceladas).toEqual([]);
    });
    afterEach(() => {
      expect(estado.canceladas).toEqual([]);
      expect(registros()).toMatchObject([{ event_type: "perda_de_periodo_anterior" }]);
      expect(estado.emails.map((e) => e.to)).toEqual(["equipe@exemplo.test"]);
    });

    it("débito confirmado: o plano segue", async () => {
      estado.faturas.push({
        ...estado.faturas[0]!,
        id: "in_nova",
        created: AGORA,
        pi: "pi_nova",
        lines: { data: [{ period: { start: AGORA - DIA, end: AGORA + 29 * DIA } }] },
      });
      await avisar("customer.subscription.updated", estado.assinaturas[0]);
      await conferir();
      expect(loja().plan_status).toBe("active");
    });

    it("débito recusado: fica atrasada, como qualquer cobrança que falha, e a contestação antiga não cancela", async () => {
      estado.assinaturas[0]!.status = "past_due";
      await avisar("customer.subscription.updated", estado.assinaturas[0]);
      await conferir();
      expect(loja().plan_status).toBe("past_due");
    });
  });

  it.each(["won", "lost"])(
    "duas abertas: encerrar a antiga (%s) não libera enquanto a outra segue aberta",
    async (fim) => {
      assinar("sub_1", { loja: "loja-1", dona: "ana", meses: 3 });
      contestar("ch_sub_1_0", "needs_response");
      contestar("ch_sub_1_2", "under_review");
      await avisarContestacao("ch_sub_1_0");
      contestar("ch_sub_1_0", fim);
      await avisarContestacao("ch_sub_1_0", "closed");
      expect(loja().plan_status).toBe("unpaid");
      expect(estado.canceladas).toEqual([]);
      contestar("ch_sub_1_2", "won");
      await avisarContestacao("ch_sub_1_2", "closed");
      expect(loja().plan_status).toBe("active");
    },
  );

  it("só uma consulta do banco emissor (warning_*): nada muda", async () => {
    assinar("sub_1", { loja: "loja-1", dona: "ana" });
    contestar("ch_sub_1_0", "warning_needs_response");
    await avisarContestacao("ch_sub_1_0");
    expect(loja().plan_status).toBe("active");
  });

  it("quem vendeu o estabelecimento contesta: o acesso que ela pagou cai, e volta se ela perder a disputa", async () => {
    banco({ shops: [novaLoja("loja-1", "nova")] });
    assinar("sub_1", { loja: "loja-1", dona: "antiga" });
    contestar("ch_sub_1_0", "needs_response");
    await avisarContestacao("ch_sub_1_0");
    expect(loja().plan_status).toBe("unpaid");
    expect(estado.emails[0]!.to).toBe("nova@exemplo.test");
    contestar("ch_sub_1_0", "won");
    await avisarContestacao("ch_sub_1_0", "closed");
    expect(loja().plan_status).toBe("active");
  });

  it("quem vendeu contesta e a nova responsável já paga o próprio plano: nada muda para ela", async () => {
    banco({ shops: [novaLoja("loja-1", "nova")] });
    assinar("sub_antiga", { loja: "loja-1", dona: "antiga", criada: AGORA - 60 * DIA });
    assinar("sub_nova", { loja: "loja-1", dona: "nova", criada: AGORA - 5 * DIA });
    await avisar("customer.subscription.updated", { id: "sub_nova" });
    contestar("ch_sub_antiga_0", "needs_response");
    await avisarContestacao("ch_sub_antiga_0");
    expect(loja().plan_status).toBe("active");
    expect(estado.emails).toEqual([]);
  });
});

describe("conferência diária com a Stripe", () => {
  it("nenhum aviso chegou: acha a contestação e o cancelamento", async () => {
    banco({ shops: [novaLoja("loja-1", "ana"), novaLoja("loja-2", "bia")] });
    assinar("sub_1", { loja: "loja-1", dona: "ana" });
    assinar("sub_2", { loja: "loja-2", dona: "bia" });
    await conferir();
    contestar("ch_sub_1_0", "needs_response");
    estado.assinaturas.find((s) => s.id === "sub_2")!.status = "canceled";
    await conferir();
    expect(loja("loja-1").plan_status).toBe("unpaid");
    expect(loja("loja-2").plan_status).toBe("canceled");
  });

  it("lista longa demais para a rodada: para no tempo e diz que faltou", async () => {
    assinar("sub_1", { loja: "loja-1", dona: "ana" });
    let relogio = Date.now();
    const agora = vi.spyOn(Date, "now").mockImplementation(() => (relogio += 61_000));
    try {
      expect(await conferir()).toMatchObject({ conferidas: 0, sincronizadas: 0, pendentes: 1 });
    } finally {
      agora.mockRestore();
    }
    expect(loja().plan_status).toBe("active");
  });

  it("estorno do plano anual achado meses depois, sem aviso nenhum", async () => {
    assinar("sub_1", { loja: "loja-1", dona: "ana" });
    await conferir();
    estornar("ch_sub_1_0");
    estado.estornadaEm.ch_sub_1_0 = AGORA - 200 * DIA;
    await conferir();
    expect(loja().plan_status).toBe("canceled");
    expect(await conferir()).toMatchObject({ sincronizadas: 0, falhas: 0 });
  });

  it.each([
    ["ainda aberta", "under_review", "unpaid"],
    ["perdida", "lost", "canceled"],
  ])(
    "contestação de 200 dias atrás num plano anual, %s, com o aviso perdido: é achada",
    async (_nome, status, fica) => {
      assinar("sub_1", { loja: "loja-1", dona: "ana" });
      Object.assign(estado.faturas[0]!.lines.data[0]!.period, {
        start: AGORA - 210 * DIA,
        end: AGORA + 155 * DIA,
      });
      contestar("ch_sub_1_0", status, AGORA - 200 * DIA);
      await conferir();
      expect(loja().plan_status).toBe(fica);
    },
  );

  it("tudo igual: confere e não grava nada", async () => {
    assinar("sub_1", { loja: "loja-1", dona: "ana" });
    await conferir();
    expect(await conferir()).toEqual({ conferidas: 1, sincronizadas: 0, falhas: 0, pendentes: 0 });
  });
});

describe("Pix devolvido", () => {
  const em = (dias: number) => new Date((AGORA + dias * DIA) * 1000).toISOString();
  const pix = (id: string, pagoHa: number, ate: number, extra: Linha = {}): Linha => ({
    id,
    shop_id: "loja-1",
    plan_code: "pro_monthly",
    status: "paid",
    amount_cents: 9900,
    correlation_id: `dz23-${id}`,
    gateway_charge_id: null,
    paid_at: em(-pagoHa),
    paid_at_confirmado: true,
    ativado_em: em(-pagoHa),
    ativa_ate: em(ate),
    ativacao_resultado: "aplicado",
    ...extra,
  });
  let devolucoes: Array<{ status: string; value: number }>;
  let resposta: number;
  const lojaPix = (ate: number) =>
    novaLoja("loja-1", "ana", { plan_origem: "woovi", plan_expires_at: em(ate) });
  const cobrancaPix = (id: string) =>
    (estado.sb!.tabelas.pix_charges as Linha[]).find((p) => p.id === id)!;

  beforeEach(() => {
    devolucoes = [{ status: "CONFIRMED", value: 9900 }];
    resposta = 200;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        expect(url).toMatch(/\/charge\/dz23-[a-z0-9]+\/refund$/);
        return Response.json({ refunds: devolucoes }, { status: resposta });
      }),
    );
  });
  const conferirPix = async (id: string) =>
    (await import("@/lib/financeiro/billing.server")).conferirEstornoDoPix(id);

  it("por inteiro: o período que ele deu acaba na hora, uma vez só", async () => {
    banco({ shops: [lojaPix(21)], pix_charges: [pix("a", 10, 21)] });
    expect(await conferirPix("a")).toBe("total");
    expect(loja().plan_status).toBe("unpaid");
    expect(cobrancaPix("a")).toMatchObject({ status: "refunded", ativacao_resultado: "estornado" });
    await conferirPix("a");
    expect(estado.emails).toHaveLength(1);
    expect(registros()).toHaveLength(1);
  });

  it.each([
    ["parcial", [{ status: "CONFIRMED", value: 4000 }], "parcial"],
    ["ainda em andamento", [{ status: "IN_PROCESSING", value: 9900 }], "em_andamento"],
    ["recusada", [{ status: "REJECTED", value: 9900 }], "nenhum"],
    ["nenhuma", [], "nenhum"],
  ])("devolução %s: o plano fica", async (_nome, da, esperado) => {
    devolucoes = da;
    banco({ shops: [lojaPix(21)], pix_charges: [pix("a", 10, 21)] });
    expect(await conferirPix("a")).toBe(esperado);
    expect(loja().plan_status).toBe("active");
  });

  it("a Woovi não responde: é erro, e o plano fica", async () => {
    resposta = 500;
    banco({ shops: [lojaPix(21)], pix_charges: [pix("a", 10, 21)] });
    await expect(conferirPix("a")).rejects.toThrow("PIX_ESTORNO_NAO_CONFERIDO");
    expect(loja().plan_status).toBe("active");
  });

  it("renovação devolvida: o plano volta ao fim do Pix que segue pago", async () => {
    banco({
      shops: [lojaPix(34)],
      pix_charges: [pix("a", 28, 3), pix("b", 1, 34)],
    });
    await conferirPix("b");
    expect(loja()).toMatchObject({ plan_status: "active", plan_expires_at: em(3) });
    expect(estado.emails).toEqual([]);
  });

  it("outro Pix pago, cujo resultado não chegou a ser gravado, continua valendo", async () => {
    banco({
      shops: [lojaPix(34)],
      pix_charges: [pix("a", 28, 3, { ativacao_resultado: null }), pix("b", 1, 34)],
    });
    await conferirPix("b");
    expect(loja()).toMatchObject({ plan_status: "active", plan_expires_at: em(3) });
    expect(estado.emails).toEqual([]);
  });

  it("devolvido o mais antigo: o seguinte passa a contar do próprio pagamento", async () => {
    banco({
      shops: [lojaPix(34)],
      pix_charges: [pix("a", 28, 3), pix("b", 1, 34)],
    });
    await conferirPix("a");
    expect(loja()).toMatchObject({ plan_status: "active", plan_expires_at: em(30) });
    expect(cobrancaPix("b").ativa_ate).toBe(em(30));
  });

  it("plano que hoje vem do cartão não muda com o Pix antigo devolvido", async () => {
    banco({ shops: [novaLoja("loja-1", "ana")], pix_charges: [pix("a", 40, -9)] });
    await conferirPix("a");
    expect(loja()).toMatchObject({ plan_status: "active", plan_origem: "stripe" });
  });

  it("ativação em andamento não concede o Pix que acabou de ser devolvido", async () => {
    banco({
      shops: [lojaPix(-60)],
      pix_charges: [
        pix("a", 1, 30, {
          status: "refunded",
          ativado_em: null,
          ativa_ate: null,
          ativacao_resultado: null,
        }),
      ],
    });
    vi.stubGlobal("fetch", async () =>
      Response.json({ charge: { correlationID: "dz23-a", status: "COMPLETED", value: 9900 } }),
    );
    const { applyWooviWebhook } = await import("@/lib/financeiro/billing.server");
    await applyWooviWebhook({ correlationID: "dz23-a" });
    expect(loja().plan_expires_at).toBe(em(-60));
    expect(cobrancaPix("a").status).toBe("refunded");
  });

  it("gravado como devolvido, mas o processo caiu antes de encerrar o período: a conferência diária termina", async () => {
    banco({ shops: [lojaPix(21)], pix_charges: [pix("a", 10, 21, { status: "refunded" })] });
    const { conferirEstornosDoPix } = await import("@/lib/financeiro/billing.server");
    expect(await conferirEstornosDoPix()).toMatchObject({ estornados: 1, falhas: 0 });
    expect(loja().plan_status).toBe("unpaid");
    expect(cobrancaPix("a").ativacao_resultado).toBe("estornado");
    expect(await conferirEstornosDoPix()).toMatchObject({ estornados: 0 });
  });

  it("mais devolvidos por encerrar do que cabe numa página: todos são encerrados", async () => {
    const linhas = Array.from({ length: 501 }, (_, i) =>
      pix(`q${i}`, 10, 21, { status: "refunded" }),
    );
    banco({ shops: [lojaPix(21)], pix_charges: linhas });
    const { conferirEstornosDoPix } = await import("@/lib/financeiro/billing.server");
    expect(await conferirEstornosDoPix()).toMatchObject({ estornados: 501, falhas: 0 });
  });

  it("mais Pix do que cabe numa página: todos são conferidos", async () => {
    devolucoes = [];
    const muitos = Array.from({ length: 1201 }, (_, i) => pix(`p${i}`, 10, 21));
    banco({ shops: [lojaPix(21)], pix_charges: muitos });
    const { conferirEstornosDoPix } = await import("@/lib/financeiro/billing.server");
    expect(await conferirEstornosDoPix()).toMatchObject({ conferidos: 1201, falhas: 0 });
  });

  it("a conferência diária acha a devolução cujo aviso se perdeu", async () => {
    banco({ shops: [lojaPix(21)], pix_charges: [pix("a", 10, 21)] });
    const { conferirEstornosDoPix } = await import("@/lib/financeiro/billing.server");
    expect(await conferirEstornosDoPix()).toEqual({
      conferidos: 1,
      estornados: 1,
      falhas: 0,
      pendentes: 0,
    });
    expect(loja().plan_status).toBe("unpaid");
  });
});
