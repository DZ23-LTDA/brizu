/**
 * Webhook da Stripe por COMPORTAMENTO (correção 11): chama o POST da rota com a
 * Stripe e o Supabase simulados e confere o que foi gravado. Substitui as
 * asserções de texto sobre src/routes/webhook/stripe.ts que viviam em
 * tests/unit/carencia-lembretes.test.ts.
 *
 * Fronteira: updateSubscriptionState é simulado — aqui se prova o que o webhook
 * DECIDE e ENVIA (status, versão, início/fim, origem) e como reage a `skipped`.
 * A gravação condicional e versionada em si é do banco
 * (brizu_gravar_estado_assinatura; verificação executável em
 * supabase/verificacoes/estado-assinatura-atomico.sql).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { makeSupabaseMock, type TableFixtures } from "../setup/supabase-mock";

type Sub = {
  id: string;
  status: string;
  customer: string;
  created?: number;
  metadata: Record<string, string>;
  items: { data: Array<Record<string, unknown>> };
  latest_invoice?: unknown;
  cancel_at_period_end?: boolean;
};

const estado = vi.hoisted(() => ({
  evento: null as null | { id: string; type: string; data: { object: unknown } },
  // estado ATUAL na Stripe, por id (cada retrieve devolve o próximo da fila, se houver)
  stripe: new Map<string, Array<Record<string, unknown>>>(),
  porCliente: [] as Array<Record<string, unknown>>,
  retrieves: [] as Array<{ id: string; opts: unknown }>,
  lists: [] as Array<Record<string, unknown>>,
  sb: null as null | ReturnType<typeof import("../setup/supabase-mock").makeSupabaseMock>,
  update: vi.fn(),
}));

vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => (options: unknown) => ({ options }),
}));
vi.mock("@/lib/infra/logger", () => ({
  logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() },
}));
vi.mock("@/lib/financeiro/stripe.server", async (orig) => ({
  // ambienteStripe e o resto vêm do módulo real (o webhook confere o ambiente do deploy)
  ...(await orig<typeof import("@/lib/financeiro/stripe.server")>()),
  verifyWebhook: async () => estado.evento,
  createStripeClient: () => ({
    // estorno e contestação têm teste próprio (plano-com-pagamento-desfeito.test.ts)
    charges: { list: () => [] },
    subscriptions: {
      retrieve: async (id: string, opts?: unknown) => {
        estado.retrieves.push({ id, opts });
        const fila = estado.stripe.get(id);
        if (!fila || fila.length === 0) {
          throw Object.assign(new Error("No such subscription"), { code: "resource_missing" });
        }
        return fila.length > 1 ? fila.shift() : fila[0];
      },
      list: (params: Record<string, unknown>) => {
        estado.lists.push(params);
        const itens = estado.porCliente.filter(
          (s) => s.customer === params.customer && s.status === params.status,
        );
        return {
          async *[Symbol.asyncIterator]() {
            yield* itens;
          },
        };
      },
    },
  }),
}));
vi.mock("@/integrations/supabase/client.server", () => ({
  get supabaseAdmin() {
    return estado.sb;
  },
}));
vi.mock("@/lib/financeiro/billing/subscription-state.server", () => ({
  updateSubscriptionState: (...args: unknown[]) => estado.update(...args),
}));

const LOJA = "loja-1";
const DONO = "dono-1";
const T0 = 1_765_000_000; // início do período (segundos)
const T1 = T0 + 30 * 86400; // fim do período

function assinatura(parcial: Partial<Sub> = {}): Sub {
  return {
    id: "sub_1",
    status: "active",
    customer: "cus_1",
    created: 100,
    metadata: { shop_id: LOJA, userId: DONO },
    items: {
      data: [
        {
          price: { id: "price_x", lookup_key: "pro_monthly", product: "prod_1" },
          current_period_start: T0,
          current_period_end: T1,
        },
      ],
    },
    ...parcial,
  };
}

function naStripe(...versoes: Sub[]) {
  estado.stripe.set(versoes[0].id, versoes as unknown as Array<Record<string, unknown>>);
}

function evento(sub: Sub, type = "customer.subscription.updated") {
  estado.evento = { id: "evt_1", type, data: { object: sub } };
}

// assinaturas de quem deixou de ser a dona devolvidas à fila; `saiu` = foi a dona desta loja numa troca registrada
let reabertas: unknown[] = [];
let saiu: string | null = null;

function montarBanco(extra: TableFixtures = {}, erros = {}) {
  reabertas = [];
  estado.sb = makeSupabaseMock(
    {
      shops: [{ id: LOJA, owner_id: DONO, plan: "pro", plan_cycle: "monthly" }],
      stripe_subscriptions: [],
      payment_provider_events: [],
      ...extra,
    },
    {
      gravar: true,
      erros,
      rpc: {
        brizu_reabrir_cobranca_a_encerrar: (a: unknown) => {
          const { _anterior, _assinatura } = a as { _anterior: string; _assinatura: string };
          if (_anterior !== saiu) return false;
          reabertas.push(_assinatura);
          return true;
        },
      },
    },
  );
  return estado.sb;
}

async function postar(env: string | null = "sandbox", ambienteDoDeploy: string | null = env) {
  // o webhook só processa o ambiente efetivo do deploy: por padrão, o mesmo do evento
  vi.stubEnv("STRIPE_ENV", ambienteDoDeploy ?? "");
  const { Route } = await import("@/routes/webhook/stripe");
  const POST = (
    Route as unknown as {
      options: { server: { handlers: { POST: (a: { request: Request }) => Promise<Response> } } };
    }
  ).options.server.handlers.POST;
  const url = `https://brizu.test/webhook/stripe${env ? `?env=${env}` : ""}`;
  return POST({ request: new Request(url, { method: "POST", body: "{}" }) });
}

const espelho = () =>
  (estado.sb!.tabelas.stripe_subscriptions ?? []) as Array<Record<string, unknown>>;
const gravacao = (n = 0) =>
  estado.update.mock.calls[n]?.[0] as {
    status: string;
    plan: string;
    cycle: string;
    atomico: Record<string, unknown>;
  };

afterEach(() => vi.unstubAllEnvs());

beforeEach(() => {
  vi.resetModules();
  estado.stripe.clear();
  estado.porCliente = [];
  estado.retrieves = [];
  estado.lists = [];
  estado.update.mockReset();
  estado.update.mockResolvedValue({ skipped: false });
  montarBanco();
});

// Aquecimento: a primeira carga da rota (e de tudo que ela puxa) custa vários segundos e, dentro do
// primeiro caso, estourava o limite de 5 s com a máquina disputada. Pagar aqui deixa cada caso medindo só a regra.
await import("@/routes/webhook/stripe");

describe("webhook Stripe: estado atual, nunca o retrato do evento", () => {
  it("usa a assinatura buscada na Stripe (com a última fatura), não a do evento", async () => {
    evento(assinatura({ status: "past_due" })); // evento antigo dizia atraso
    naStripe(assinatura({ status: "active" })); // hoje está paga
    const r = await postar();
    expect(r.status).toBe(200);
    expect(estado.retrieves[0]).toEqual({ id: "sub_1", opts: { expand: ["latest_invoice"] } });
    expect(gravacao().status).toBe("active");
    expect(gravacao().plan).toBe("pro");
  });

  it("fatura: a assinatura vem de invoice.subscription ou de parent.subscription_details", async () => {
    estado.evento = {
      id: "evt_2",
      type: "invoice.payment_failed",
      data: { object: { parent: { subscription_details: { subscription: "sub_1" } } } },
    };
    naStripe(assinatura());
    await postar();
    expect(estado.retrieves[0]?.id).toBe("sub_1");
    expect(estado.update).toHaveBeenCalledTimes(1);
  });

  it("a versão gravada é o instante da consulta (consulta mais nova vence)", async () => {
    evento(assinatura());
    naStripe(assinatura());
    const antes = new Date().toISOString();
    await postar();
    const versao = gravacao().atomico.versao as string;
    expect(versao >= antes).toBe(true);
    expect(versao <= new Date().toISOString()).toBe(true);
  });

  it("reprocessar o mesmo evento grava de novo (sem deduplicação por event_id)", async () => {
    evento(assinatura());
    naStripe(assinatura());
    await postar();
    await postar();
    expect(estado.update).toHaveBeenCalledTimes(2);
  });

  it("env ausente ou inválido: 400 (a Stripe reenvia e o erro aparece no painel)", async () => {
    evento(assinatura());
    naStripe(assinatura());
    expect((await postar(null)).status).toBe(400);
    expect((await postar("producao")).status).toBe(400);
    expect(estado.update).not.toHaveBeenCalled();
  });
});

describe("webhook Stripe: status e vencimento do atraso", () => {
  it("past_due vira atraso; unpaid e paused viram sem pagamento", async () => {
    for (const [daStripe, esperado] of [
      ["past_due", "past_due"],
      ["unpaid", "unpaid"],
      ["paused", "unpaid"],
      ["canceled", "canceled"],
      ["trialing", "active"],
    ] as const) {
      estado.update.mockClear();
      evento(assinatura({ status: daStripe }));
      naStripe(assinatura({ status: daStripe }));
      await postar();
      expect(gravacao().status, daStripe).toBe(esperado);
    }
  });

  it("atraso: vencimento = início da fatura em aberto (renovação), ignorando proração", async () => {
    const renovacao = T0 + 10 * 86400;
    const sub = assinatura({
      status: "past_due",
      latest_invoice: {
        status: "open",
        lines: {
          data: [
            { period: { start: renovacao } },
            // proração (campo antigo e o novo, em parent) começa depois e é ignorada
            { proration: true, period: { start: renovacao + 5 * 86400 } },
            {
              parent: { subscription_item_details: { proration: true } },
              period: { start: renovacao + 6 * 86400 },
            },
          ],
        },
      },
    });
    evento(sub);
    naStripe(sub);
    await postar();
    expect(gravacao().atomico.inicioPeriodo).toBe(new Date(renovacao * 1000).toISOString());
    expect(gravacao().atomico.fimPeriodo).toBe(new Date(T1 * 1000).toISOString());
  });

  it("atraso: fatura anterior ao período corrente não puxa o vencimento para trás", async () => {
    const sub = assinatura({
      status: "past_due",
      latest_invoice: { status: "open", lines: { data: [{ period: { start: T0 - 86400 } }] } },
    });
    evento(sub);
    naStripe(sub);
    await postar();
    expect(gravacao().atomico.inicioPeriodo).toBe(new Date(T0 * 1000).toISOString());
  });

  it("atraso sem fatura em aberto: nenhum início é enviado (o banco mantém o vencimento)", async () => {
    const sub = assinatura({ status: "past_due", latest_invoice: { status: "paid" } });
    evento(sub);
    naStripe(sub);
    await postar();
    expect(gravacao().atomico.inicioPeriodo).toBeNull();
  });

  it("fora do atraso o início é o do período", async () => {
    evento(assinatura());
    naStripe(assinatura());
    await postar();
    expect(gravacao().atomico.inicioPeriodo).toBe(new Date(T0 * 1000).toISOString());
  });

  it("só 'active' pode rebaixar plano de outra origem; o resto rebaixa só o da Stripe", async () => {
    for (const s of ["past_due", "canceled", "trialing", "unpaid"]) {
      estado.update.mockClear();
      evento(assinatura({ status: s }));
      naStripe(assinatura({ status: s }));
      await postar();
      expect(gravacao().atomico.rebaixarSoDaOrigem, s).toBe("stripe");
    }
    estado.update.mockClear();
    evento(assinatura());
    naStripe(assinatura());
    await postar();
    expect(gravacao().atomico).not.toHaveProperty("rebaixarSoDaOrigem");
  });
});

describe("webhook Stripe: reconferência depois de rebaixar", () => {
  it("rebaixou e a Stripe já confirmou o pagamento: grava o pago com versão nova", async () => {
    evento(assinatura({ status: "past_due" }));
    naStripe(assinatura({ status: "past_due" }), assinatura({ status: "active" }));
    await postar();
    expect(estado.update).toHaveBeenCalledTimes(2);
    expect(gravacao(0).status).toBe("past_due");
    expect(gravacao(1).status).toBe("active");
    expect((gravacao(1).atomico.versao as string) >= (gravacao(0).atomico.versao as string)).toBe(
      true,
    );
  });

  it("rebaixou e segue em atraso: não grava de novo", async () => {
    evento(assinatura({ status: "past_due" }));
    naStripe(assinatura({ status: "past_due" }));
    await postar();
    expect(estado.update).toHaveBeenCalledTimes(1);
    expect(estado.retrieves).toHaveLength(2);
  });
});

describe("webhook Stripe: loja certa e de quem é", () => {
  it("aceita shop_id (gravado pelo checkout) e shopId (legado)", async () => {
    for (const metadata of [{ shop_id: LOJA }, { shopId: LOJA }] as Record<string, string>[]) {
      estado.update.mockClear();
      evento(assinatura({ metadata }));
      naStripe(assinatura({ metadata }));
      await postar();
      expect((estado.update.mock.calls[0]?.[0] as { shopId: string }).shopId).toBe(LOJA);
    }
  });

  it("loja de outro usuário não é tocada (nem espelho)", async () => {
    const sub = assinatura({ metadata: { shop_id: LOJA, userId: "intruso" } });
    evento(sub);
    naStripe(sub);
    expect((await postar()).status).toBe(200);
    expect(estado.update).not.toHaveBeenCalled();
    expect(espelho()).toEqual([]);
  });

  it("de quem deixou de ser a dona: a loja não muda e a cobrança volta para a fila", async () => {
    saiu = "anterior";
    const deQuemSaiu = assinatura({ metadata: { shop_id: LOJA, userId: "anterior" } });
    naStripe(deQuemSaiu);
    evento(deQuemSaiu);
    const linha = { stripe_subscription_id: "sub_1", user_id: "anterior", status: "past_due" };
    montarBanco({ stripe_subscriptions: [linha] });
    expect((await postar()).status).toBe(200);
    saiu = null;
    expect(estado.update).not.toHaveBeenCalled();
    expect(reabertas).toEqual(["sub_1"]);
    expect(espelho()).toMatchObject([{ user_id: "anterior", status: "active" }]);
  });

  it("sem userId na metadata: vale quem o espelho registrou, não a dona do momento", async () => {
    const semQuem = assinatura({ metadata: { shop_id: LOJA } });
    naStripe(semQuem);
    evento(semQuem);
    const linha = { stripe_subscription_id: "sub_1", user_id: "anterior", status: "past_due" };
    montarBanco({ stripe_subscriptions: [linha] });
    expect((await postar()).status).toBe(200);
    expect(estado.update).not.toHaveBeenCalled();
    expect(espelho()).toMatchObject([{ user_id: "anterior" }]);
  });

  it("loja da metadata inexistente: nada gravado", async () => {
    const sub = assinatura({ metadata: { shop_id: "nao-existe", userId: DONO } });
    evento(sub);
    naStripe(sub);
    await postar();
    expect(estado.update).not.toHaveBeenCalled();
    expect(espelho()).toEqual([]);
  });

  it("checkout abandonado (incomplete/incomplete_expired): loja intacta, espelho gravado", async () => {
    for (const s of ["incomplete", "incomplete_expired"]) {
      montarBanco();
      evento(assinatura({ status: s }));
      naStripe(assinatura({ status: s }));
      await postar();
      expect(estado.update, s).not.toHaveBeenCalled();
      expect(espelho()[0]?.status, s).toBe(s);
    }
  });
});

describe("webhook Stripe: só o ambiente efetivo do deploy", () => {
  it("evento de outro ambiente é recusado: 400 e nada gravado (nos dois sentidos)", async () => {
    for (const [doEvento, doDeploy] of [
      ["sandbox", "live"],
      ["live", "sandbox"],
    ] as const) {
      estado.update.mockClear();
      evento(assinatura());
      naStripe(assinatura());
      const r = await postar(doEvento, doDeploy);
      expect(r.status).toBe(400);
      expect(estado.update).not.toHaveBeenCalled();
      expect(espelho()).toEqual([]);
    }
  });

  it("ambiente do deploy mal configurado: 503 (a Stripe reenvia depois), nada gravado", async () => {
    evento(assinatura());
    naStripe(assinatura());
    const r = await postar("live", "producao");
    expect(r.status).toBe(503);
    expect(estado.update).not.toHaveBeenCalled();
  });
});

describe("webhook Stripe: espelho", () => {
  it("grava o espelho com o ambiente e o id do evento", async () => {
    evento(assinatura());
    naStripe(assinatura());
    await postar("live");
    expect(espelho()).toHaveLength(1);
    expect(espelho()[0]).toMatchObject({
      shop_id: LOJA,
      user_id: DONO,
      stripe_subscription_id: "sub_1",
      environment: "live",
      event_id: "stripe_evt_1",
      status: "active",
    });
  });

  it("falha no espelho devolve erro à Stripe (nova tentativa completa o que faltou)", async () => {
    montarBanco({}, { "stripe_subscriptions.upsert": { message: "falhou" } });
    evento(assinatura());
    naStripe(assinatura());
    expect((await postar()).status).toBe(400);
  });

  // o banco recusa mexer no acesso (concessão da plataforma ou Pix em dia): o espelho registra assim mesmo o que a
  // Stripe diz, senão ele seguiria "em dia" quando a concessão acabasse
  it.each(["canceled", "past_due"])(
    "o acesso não vem do cartão e a Stripe avisa %s: a loja fica, o espelho muda",
    async (situacao) => {
      montarBanco({
        stripe_subscriptions: [
          { stripe_subscription_id: "sub_1", shop_id: LOJA, status: "active" },
        ],
      });
      estado.update.mockResolvedValue({ skipped: true });
      evento(assinatura({ status: situacao }));
      naStripe(assinatura({ status: situacao }));
      expect((await postar()).status).toBe(200);
      expect(espelho()).toMatchObject([{ stripe_subscription_id: "sub_1", status: situacao }]);
    },
  );

  // quem recusa a consulta mais velha é o banco, linha a linha (tests/sql/cobranca-da-dona-anterior.sql)
  it("o espelho leva o instante da consulta, o mesmo que ordena a loja", async () => {
    evento(assinatura());
    naStripe(assinatura());
    await postar();
    expect(espelho()[0]!.consultado_em).toBe(gravacao().atomico.versao);
    expect(espelho()[0]!.consultado_em).toBeTruthy();
  });
});

describe("webhook Stripe: outra assinatura em dia da mesma loja", () => {
  it("assinatura antiga cancelada não rebaixa a loja que tem outra em dia (confirmada na Stripe)", async () => {
    montarBanco({
      stripe_subscriptions: [
        {
          stripe_subscription_id: "sub_nova",
          shop_id: LOJA,
          status: "active",
          environment: "sandbox",
        },
      ],
    });
    naStripe(assinatura({ id: "sub_nova", created: 200 }));
    evento(assinatura({ status: "canceled" }));
    naStripe(assinatura({ status: "canceled" }));
    await postar();
    expect(estado.update).not.toHaveBeenCalled();
    expect(estado.retrieves.map((r) => r.id)).toContain("sub_nova");
  });

  it("o espelho da PRÓPRIA assinatura do evento não conta como 'outra em dia'", async () => {
    montarBanco({
      stripe_subscriptions: [
        // espelho velho da própria sub_1, ainda marcado como ativo
        {
          stripe_subscription_id: "sub_1",
          shop_id: LOJA,
          status: "active",
          environment: "sandbox",
        },
      ],
    });
    evento(assinatura({ status: "past_due" }));
    naStripe(assinatura({ status: "past_due" }));
    await postar();
    expect(gravacao().status).toBe("past_due");
  });

  it("o espelho diz em dia, mas a Stripe diz cancelada: a outra não prevalece", async () => {
    montarBanco({
      stripe_subscriptions: [
        {
          stripe_subscription_id: "sub_nova",
          shop_id: LOJA,
          status: "active",
          environment: "sandbox",
        },
      ],
    });
    naStripe(assinatura({ id: "sub_nova", status: "canceled" }));
    evento(assinatura({ status: "past_due" }));
    naStripe(assinatura({ status: "past_due" }));
    await postar();
    expect(gravacao().status).toBe("past_due");
  });

  it("assinatura apagada na Stripe (resource_missing) não conta", async () => {
    montarBanco({
      stripe_subscriptions: [
        {
          stripe_subscription_id: "sub_sumiu",
          shop_id: LOJA,
          status: "active",
          environment: "sandbox",
        },
      ],
    });
    evento(assinatura({ status: "past_due" }));
    naStripe(assinatura({ status: "past_due" }));
    expect((await postar()).status).toBe(200);
    expect(gravacao().status).toBe("past_due");
  });

  it("espelho de outro ambiente não é candidata (nos dois sentidos)", async () => {
    for (const [envDoEvento, envDoEspelho] of [
      ["sandbox", "live"],
      ["live", "sandbox"],
    ] as const) {
      estado.update.mockClear();
      estado.retrieves = [];
      montarBanco({
        stripe_subscriptions: [
          {
            stripe_subscription_id: "sub_outro_env",
            shop_id: LOJA,
            status: "active",
            environment: envDoEspelho,
          },
        ],
      });
      naStripe(assinatura({ id: "sub_outro_env", created: 200 }));
      evento(assinatura({ status: "canceled" }));
      naStripe(assinatura({ status: "canceled" }));
      await postar(envDoEvento);
      expect(gravacao().status, envDoEvento).toBe("canceled");
      expect(estado.retrieves.map((r) => r.id)).not.toContain("sub_outro_env");
    }
  });

  it("candidatas também vêm direto da Stripe (mesmo cliente e mesma loja), sem espelho", async () => {
    estado.porCliente = [
      { ...assinatura({ id: "sub_cliente", created: 200 }) },
      // mesma pessoa, outra loja: não conta
      { ...assinatura({ id: "sub_outra_loja", created: 300, metadata: { shop_id: "loja-2" } }) },
    ];
    evento(assinatura({ status: "past_due" }));
    naStripe(assinatura({ status: "past_due" }));
    await postar();
    expect(estado.update).not.toHaveBeenCalled();
    expect(estado.lists).toEqual([
      { customer: "cus_1", status: "active", limit: 100 },
      { customer: "cus_1", status: "trialing", limit: 100 },
    ]);
  });

  it("duas ativas: a mais antiga não toma o lugar da mais recente", async () => {
    estado.porCliente = [{ ...assinatura({ id: "sub_recente", created: 500 }) }];
    evento(assinatura({ created: 100 }));
    naStripe(assinatura({ created: 100 }));
    await postar();
    expect(estado.update).not.toHaveBeenCalled();
  });

  it("duas ativas: a mais recente grava normalmente", async () => {
    estado.porCliente = [{ ...assinatura({ id: "sub_antiga", created: 50 }) }];
    evento(assinatura({ created: 100 }));
    naStripe(assinatura({ created: 100 }));
    await postar();
    expect(gravacao().status).toBe("active");
  });
});
