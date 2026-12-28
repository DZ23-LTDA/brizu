/**
 * R64: a cobrança de quem deixou de ser a dona termina na Stripe (Stripe e banco simulados). A fila em si é provada em
 * tests/sql/cobranca-da-dona-anterior.sql.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { makeSupabaseMock } from "../setup/supabase-mock";

type Objeto = Record<string, unknown>;
const estado = vi.hoisted(() => ({
  sb: null as null | ReturnType<typeof import("../setup/supabase-mock").makeSupabaseMock>,
  assinatura: null as null | Record<string, unknown>,
  sessao: null as null | Record<string, unknown>,
  abertas: [] as string[],
  chamadas: [] as string[],
  virou: false,
  falha: null as null | { em: string; erro: Error },
  erroNoLog: vi.fn(),
  avisar: vi.fn(),
  conferirDevolucoes: vi.fn(),
}));

vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => (options: unknown) => ({ options }),
}));
vi.mock("@/lib/financeiro/billing/aviso-a-quem-saiu.server", () => ({
  avisarQuemSaiu: estado.avisar,
}));
vi.mock("@/lib/financeiro/billing/devolucao-do-plano.server", () => ({
  conferirDevolucoes: estado.conferirDevolucoes,
}));
vi.mock("@/lib/infra/logger", () => ({
  logger: { error: estado.erroNoLog, warn: vi.fn(), info: vi.fn(), debug: vi.fn() },
}));
vi.mock("@/integrations/supabase/client.server", () => ({
  get supabaseAdmin() {
    return estado.sb;
  },
}));
vi.mock("@/lib/financeiro/stripe.server", () => {
  const passo = (nome: string, id: string, extra?: unknown) => {
    estado.chamadas.push(extra ? `${nome} ${id} ${JSON.stringify(extra)}` : `${nome} ${id}`);
    if (estado.falha?.em === nome) throw estado.falha.erro;
  };
  const sumiu = () => Object.assign(new Error("No such object"), { code: "resource_missing" });
  return {
    createStripeClient: () => ({
      subscriptions: {
        retrieve: async (id: string) => {
          if (estado.falha?.em === "ler") throw estado.falha.erro;
          if (!estado.assinatura) throw sumiu();
          return { ...estado.assinatura, id };
        },
        update: async (id: string, p: Objeto) => {
          passo("renovacao", id, p);
          Object.assign(estado.assinatura!, p);
          if (estado.virou) estado.assinatura!.latest_invoice = { status: "open" };
        },
        cancel: async (id: string, p: Objeto) => {
          passo("cancelar", id, p);
          estado.assinatura!.status = "canceled";
        },
      },
      invoices: {
        list: () => ({
          async *[Symbol.asyncIterator]() {
            yield* estado.abertas.map((id) => ({ id }));
          },
        }),
        voidInvoice: async (id: string) => {
          passo("anular", id);
          estado.abertas = estado.abertas.filter((x) => x !== id);
        },
      },
      checkout: {
        sessions: {
          retrieve: async () => {
            if (!estado.sessao) throw sumiu();
            return estado.sessao;
          },
          expire: async (id: string) => passo("expirar", id),
        },
      },
    }),
  };
});

const { assinaturaDeQuemSaiu, encerrarCobrancasPendentes } =
  await import("@/lib/financeiro/billing/encerrar-cobranca-anterior.server");

let baixas: Objeto[];
let reaberturas: Objeto[];

function montar({
  tipo = "assinatura",
  tentativas = 1,
  segue = true,
  baixa = true as boolean,
  reabre = true,
} = {}) {
  baixas = [];
  reaberturas = [];
  const referencia = tipo === "sessao" ? "cs_1" : "sub_1";
  estado.sb = makeSupabaseMock(
    {
      stripe_subscriptions: [
        {
          stripe_subscription_id: "sub_1",
          user_id: "ana",
          status: "active",
          cancel_at_period_end: false,
        },
      ],
    },
    {
      gravar: true,
      rpc: {
        brizu_reservar_cobrancas_a_encerrar: () => [
          {
            id: "p1",
            reserva: "r1",
            shop_id: "loja",
            nome_da_loja: "Studio Ana",
            anterior: "ana",
            ambiente: "sandbox",
            tipo,
            referencia,
            tentativas,
          },
        ],
        brizu_cobranca_segue_a_encerrar: () => segue,
        brizu_concluir_cobranca_a_encerrar: (a: unknown) => {
          baixas.push(a as Objeto);
          return baixa;
        },
        brizu_reabrir_cobranca_a_encerrar: (a: unknown) => {
          reaberturas.push(a as Objeto);
          return reabre;
        },
      },
    },
  );
}

const naStripe = (extra: Objeto = {}) => ({
  status: "active",
  cancel_at_period_end: false,
  metadata: { shop_id: "loja", userId: "ana" },
  latest_invoice: { id: "in_paga", status: "paid" },
  ...extra,
});
const espelho = () => (estado.sb!.tabelas.stripe_subscriptions as Objeto[])[0];

beforeEach(() => {
  estado.assinatura = naStripe();
  estado.sessao = null;
  estado.abertas = [];
  estado.chamadas = [];
  estado.falha = null;
  estado.virou = false;
  estado.erroNoLog.mockClear();
  estado.avisar.mockClear();
  estado.conferirDevolucoes.mockResolvedValue({ conferidas: 0, pendentes: 0, falhas: 0 });
  montar();
});

describe("assinatura de quem deixou de ser a dona", () => {
  it("avisa quem saiu, com o nome da hora da troca, só depois da baixa gravada", async () => {
    await encerrarCobrancasPendentes("loja");
    expect(estado.avisar).toHaveBeenCalledExactlyOnceWith("ana", "Studio Ana");
    estado.avisar.mockClear();
    montar({ baixa: false });
    await encerrarCobrancasPendentes("loja");
    expect(estado.avisar).not.toHaveBeenCalled();
  });

  it("dispensada (a loja voltou para ela): não recebe aviso", async () => {
    montar({ segue: false });
    await encerrarCobrancasPendentes("loja");
    expect(estado.avisar).not.toHaveBeenCalled();
  });

  it("período pago: só deixa de renovar, sem cancelar nem devolver nada", async () => {
    const r = await encerrarCobrancasPendentes("loja");
    expect(estado.chamadas).toEqual(['renovacao sub_1 {"cancel_at_period_end":true}']);
    expect(r).toMatchObject({ encerradas: 1, ficaram: 0 });
    expect(baixas[0]).toMatchObject({ _id: "p1", _reserva: "r1", _erro: undefined });
    expect(espelho()).toMatchObject({ status: "active", cancel_at_period_end: true });
  });

  it("período pago, mas com fatura antiga em aberto: mantém o período e anula a antiga", async () => {
    estado.abertas = ["in_antiga"];
    expect(await encerrarCobrancasPendentes("loja")).toMatchObject({ encerradas: 1 });
    expect(estado.chamadas).toEqual([
      'renovacao sub_1 {"cancel_at_period_end":true}',
      "anular in_antiga",
    ]);
    expect(espelho()).toMatchObject({ status: "active", cancel_at_period_end: true });
  });

  it("período pago e a fatura antiga não pôde ser anulada: a pendência fica", async () => {
    estado.abertas = ["in_antiga"];
    estado.falha = { em: "anular", erro: new Error("fora") };
    expect(await encerrarCobrancasPendentes("loja")).toMatchObject({ encerradas: 0, ficaram: 1 });
  });

  it("repetir depois de já encerrada não faz nada na Stripe", async () => {
    estado.assinatura = naStripe({ cancel_at_period_end: true });
    await encerrarCobrancasPendentes();
    expect(estado.chamadas).toEqual([]);
    expect(baixas[0]).toMatchObject({ _erro: undefined });
  });

  it.each([
    ["em atraso", { status: "past_due", latest_invoice: { status: "open" } }],
    ["renovação ainda não paga", { latest_invoice: { status: "draft" } }],
    ["já sem renovar, mas em atraso", { status: "past_due", cancel_at_period_end: true }],
  ])("%s: cancela já e anula a fatura aberta", async (_, extra) => {
    estado.assinatura = naStripe(extra);
    estado.abertas = ["in_1", "in_2"];
    await encerrarCobrancasPendentes();
    expect(estado.chamadas).toEqual([
      'cancelar sub_1 {"prorate":false,"invoice_now":false}',
      "anular in_1",
      "anular in_2",
    ]);
    expect(espelho()).toMatchObject({ status: "canceled" });
  });

  it("cancelou e a anulação falhou: fica pendente, e a próxima só anula", async () => {
    estado.assinatura = naStripe({ status: "past_due" });
    estado.abertas = ["in_1"];
    estado.falha = {
      em: "anular",
      erro: Object.assign(new Error("a fatura de ana@exemplo.com"), { type: "StripeAPIError" }),
    };
    expect(await encerrarCobrancasPendentes()).toMatchObject({ encerradas: 0, ficaram: 1 });
    // só o código vai para o banco: a mensagem da Stripe pode citar dado de quem paga
    expect(baixas[0]).toMatchObject({ _erro: "StripeAPIError" });

    estado.falha = null;
    estado.chamadas = [];
    expect(await encerrarCobrancasPendentes()).toMatchObject({ encerradas: 1 });
    expect(estado.chamadas).toEqual(["anular in_1"]);
  });

  it("Stripe fora do ar: nada concluído; da 3ª tentativa em diante, alerta à plataforma", async () => {
    estado.falha = {
      em: "ler",
      erro: Object.assign(new Error("x"), { type: "StripeConnectionError" }),
    };
    expect(await encerrarCobrancasPendentes()).toMatchObject({ ficaram: 1, alertas: 0 });
    expect(estado.erroNoLog).not.toHaveBeenCalled();
    montar({ tentativas: 3 });
    expect(await encerrarCobrancasPendentes()).toMatchObject({ ficaram: 1, alertas: 1 });
    expect(estado.erroNoLog).toHaveBeenCalledOnce();
  });

  it("o período virou entre a leitura e a escrita: não conclui; a próxima cancela e anula", async () => {
    estado.virou = true;
    expect(await encerrarCobrancasPendentes()).toMatchObject({ encerradas: 0, ficaram: 1 });
    expect(baixas[0]).toMatchObject({ _erro: "nao_confirmado" });
    estado.virou = false;
    estado.abertas = ["in_nova"];
    estado.chamadas = [];
    expect(await encerrarCobrancasPendentes()).toMatchObject({ encerradas: 1 });
    expect(estado.chamadas[0]).toContain("cancelar sub_1");
    expect(estado.chamadas[1]).toBe("anular in_nova");
  });

  it("a loja voltou para ela: não toca na assinatura e dispensa a pendência", async () => {
    montar({ segue: false });
    await encerrarCobrancasPendentes();
    expect(estado.chamadas).toEqual([]);
    expect(baixas[0]).toMatchObject({ _dispensar: true });
  });

  it("assinatura de outra loja nunca é tocada", async () => {
    estado.assinatura = naStripe({ metadata: { shop_id: "outra" } });
    await encerrarCobrancasPendentes();
    expect(estado.chamadas).toEqual([]);
    expect(baixas[0]).toMatchObject({ _erro: "assinatura_de_outra_loja" });
  });

  it("baixa recusada pelo banco não conta como encerrada", async () => {
    montar({ baixa: false });
    expect(await encerrarCobrancasPendentes()).toMatchObject({ encerradas: 0, ficaram: 1 });
  });
});

describe("sessão de checkout de quem deixou de ser a dona", () => {
  beforeEach(() => montar({ tipo: "sessao" }));
  const sessao = (extra: Objeto = {}) => ({
    status: "open",
    metadata: { userId: "ana" },
    ...extra,
  });

  it("aberta: expira", async () => {
    estado.sessao = sessao();
    await encerrarCobrancasPendentes();
    expect(estado.chamadas).toEqual(["expirar cs_1"]);
  });

  it("já paga: a assinatura entra na fila no lugar dela", async () => {
    estado.sessao = sessao({ status: "complete", subscription: "sub_9" });
    await encerrarCobrancasPendentes();
    expect(estado.chamadas).toEqual([]);
    expect(baixas[0]).toMatchObject({ _assinatura: "sub_9", _erro: undefined });
  });

  it("sem dizer de quem é: fica pendente para a plataforma conferir", async () => {
    estado.sessao = sessao({ metadata: {} });
    expect(await encerrarCobrancasPendentes()).toMatchObject({ ficaram: 1 });
    expect(baixas[0]).toMatchObject({ _erro: "sessao_sem_pessoa" });
  });

  it("da nova dona: não expira", async () => {
    estado.sessao = sessao({ metadata: { userId: "bia" } });
    await encerrarCobrancasPendentes();
    expect(estado.chamadas).toEqual([]);
    expect(baixas[0]).toMatchObject({ _dispensar: true });
  });
});

describe("evento da Stripe de quem deixou de ser a dona", () => {
  const consultadoEm = "2026-12-25T12:00:00.000Z";
  const de = { shopId: "loja", anterior: "ana", ambiente: "sandbox" as const, consultadoEm };
  const chegou = (extra: Objeto) =>
    assinaturaDeQuemSaiu({ ...naStripe(extra), id: "sub_1" } as never, de);

  it("religou a renovação: volta para a fila", async () => {
    expect(await chegou({ cancel_at_period_end: false })).toBe(true);
    expect(reaberturas).toEqual([
      { _shop_id: "loja", _anterior: "ana", _ambiente: "sandbox", _assinatura: "sub_1" },
    ]);
  });

  it("terminou: só o espelho muda", async () => {
    expect(await chegou({ status: "canceled" })).toBe(true);
    expect(reaberturas).toEqual([]);
    expect(espelho()).toMatchObject({ status: "canceled", consultado_em: consultadoEm });
  });

  it("de quem nunca foi a dona: não é tratado aqui", async () => {
    montar({ reabre: false });
    expect(await chegou({})).toBe(false);
  });
});

describe("rotina agendada", () => {
  const SEGREDO = "segredo-de-teste-com-mais-de-32-caracteres";
  afterEach(() => vi.unstubAllEnvs());
  async function chamar(segredo?: string) {
    vi.stubEnv("CRON_SECRET", SEGREDO);
    const { Route } = await import("@/routes/api/public/hooks/encerrar-cobrancas");
    const rota = Route as unknown as {
      options: { server: { handlers: { POST: (a: { request: Request }) => Promise<Response> } } };
    };
    const headers: Record<string, string> = segredo ? { "x-cron-secret": segredo } : {};
    const request = new Request("https://brizu.test/x", { method: "POST", headers });
    return (await rota.options.server.handlers.POST({ request })).status;
  }

  it("sem o segredo, ou com o errado, não encerra nada", async () => {
    expect(await chamar()).toBe(401);
    expect(await chamar("outro-segredo-com-mais-de-32-caracteres!!")).toBe(401);
    expect(estado.chamadas).toEqual([]);
    expect(baixas).toEqual([]);
  });

  it("200 com tudo encerrado; 503 enquanto sobrar cobrança", async () => {
    expect(await chamar(SEGREDO)).toBe(200);
    montar({ baixa: false });
    expect(await chamar(SEGREDO)).toBe(503);
  });

  it("503 enquanto sobrar devolução de mensalidade, ou se ela não pôde ser conferida", async () => {
    estado.conferirDevolucoes.mockResolvedValue({ conferidas: 1, pendentes: 1, falhas: 0 });
    expect(await chamar(SEGREDO)).toBe(503);
    estado.conferirDevolucoes.mockResolvedValue({ conferidas: 1, pendentes: 0, falhas: 1 });
    expect(await chamar(SEGREDO)).toBe(503);
    estado.conferirDevolucoes.mockRejectedValue(new Error("fora"));
    expect(await chamar(SEGREDO)).toBe(503);
  });
});
