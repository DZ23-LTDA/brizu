import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  // modo estrito do mock (as gravações alteram as fixtures): só nos testes do
  // QR substituído, que precisam provar que a rotina tira a marca
  gravar: false,
  pixError: false,
  shopError: false,
  pending: [] as Record<string, unknown>[],
  shops: [] as Record<string, unknown>[],
  update: vi.fn(),
  fetch: vi.fn(),
}));
// mock único do Supabase (correção 11), modo legado: os filtros eq/lt/is/in,
// order e limit da rotina são aplicados de verdade (plan_status, vencimento,
// status do Pix), então uma consulta que selecionasse as lojas erradas aparece
// no resultado. O modo estrito não serve aqui: a reconciliação Pix
// (quest/billing.server.ts, em edição noutra sessão) usa tabelas e gravações
// fora deste cenário; as gravações da rotina passam por updateSubscriptionState,
// conferido pelo mock acima.
vi.mock("@/integrations/supabase/client.server", async () => {
  const { makeSupabaseMock } = await import("../setup/supabase-mock");
  return {
    get supabaseAdmin() {
      return makeSupabaseMock(
        {
          shops: state.shops,
          pix_charges: state.pending,
          subscription_overrides: [],
          stripe_subscriptions: [],
          platform_notifications: [],
        },
        {
          gravar: state.gravar,
          erros: {
            ...(state.pixError
              ? { "pix_charges.select": { message: "private-database-details" } }
              : {}),
            ...(state.shopError ? { "shops.select": { message: "private-database-details" } } : {}),
          },
        },
      );
    },
  };
});
vi.mock("@/lib/financeiro/billing/subscription-state.server", () => ({
  updateSubscriptionState: state.update,
  toBillingCycle: (value: string) => (value === "yearly" ? "yearly" : "monthly"),
}));
vi.mock("@/lib/infra/logger", () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));
// lembretes de cobrança têm teste próprio (tests/unit/carencia-lembretes.test.ts)
vi.mock("@/lib/financeiro/billing/lembretes-cobranca.server", () => ({
  enviarLembretesCobranca: vi
    .fn()
    .mockResolvedValue({ verificadas: 0, enviados: 0, falhas: 0, semCanal: 0 }),
}));
// os avisos de fim do teste têm teste próprio (tests/unit/lembretes-do-teste.test.ts)
const lembretesDoTeste = vi.hoisted(() => vi.fn());
vi.mock("@/lib/financeiro/billing/lembretes-do-teste.server", () => ({
  enviarLembretesDoTeste: lembretesDoTeste,
}));
// a conferência com a Stripe tem teste próprio (tests/unit/plano-com-pagamento-desfeito.test.ts)
const conferirAssinaturas = vi.hoisted(() => vi.fn());
vi.mock("@/lib/financeiro/billing/conferencia-assinaturas.server", () => ({ conferirAssinaturas }));
import { reconcilePendingPixCharges } from "@/lib/financeiro/billing.server";
import { Route } from "@/routes/api/public/hooks/billing-reconcile";
const post = (
  Route.options.server as {
    handlers: { POST: (args: { request: Request }) => Promise<Response> };
  }
).handlers.POST;
const run = (secret = "synthetic-cron") =>
  post({
    request: new Request("https://qa.invalid/api/public/hooks/billing-reconcile", {
      method: "POST",
      headers: { "x-cron-secret": secret },
    }),
  });

const pendente = () => ({
  id: "charge-a",
  shop_id: "shop-a",
  correlation_id: "dz23-a",
  amount_cents: 9900,
  status: "pending",
});
const ativa = (correlationID: string) => ({ correlationID, value: 9900, status: "ACTIVE" });

beforeEach(() => {
  state.gravar = false;
  state.pixError = false;
  state.shopError = false;
  state.pending = [];
  state.shops = [];
  state.update.mockReset().mockResolvedValue({ success: true });
  state.fetch.mockReset();
  lembretesDoTeste
    .mockReset()
    .mockResolvedValue({ verificadas: 0, enviados: 0, falhas: 0, semCanal: 0 });
  conferirAssinaturas
    .mockReset()
    .mockResolvedValue({ conferidas: 0, sincronizadas: 0, falhas: 0, pendentes: 0 });
  vi.stubGlobal("fetch", state.fetch);
  vi.stubEnv("CRON_SECRET", "synthetic-cron");
  vi.stubEnv("WOOVI_APP_ID", "synthetic-provider");
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("reconciliação autenticada sem falso sucesso", () => {
  it("conferência com a Stripe incompleta ou fora do ar não é sucesso, e o resto da rotina roda", async () => {
    conferirAssinaturas.mockResolvedValueOnce({
      conferidas: 9,
      sincronizadas: 0,
      falhas: 0,
      pendentes: 1,
    });
    expect((await run()).status).toBe(503);
    conferirAssinaturas.mockRejectedValueOnce(new Error("rede"));
    const r = await run();
    expect(r.status).toBe(503);
    expect(await r.json()).toMatchObject({
      assinaturasIndisponiveis: true,
      lembretesIndisponiveis: false,
    });
  });

  it("recusa segredo inválido antes do provedor e do dunning", async () => {
    expect((await run("wrong")).status).toBe(401);
    expect(state.fetch).not.toHaveBeenCalled();
    expect(state.update).not.toHaveBeenCalled();
  });
  it("retorna 503 e não altera planos se a leitura de lojas falha", async () => {
    state.shopError = true;
    const response = await run();
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({ success: false });
    expect(state.update).not.toHaveBeenCalled();
  });
  it("recusa leitura Pix falha sem chamar provedor", async () => {
    state.pixError = true;
    await expect(reconcilePendingPixCharges()).rejects.toThrow("PIX_RECONCILE_QUERY_FAILED");
    expect(state.fetch).not.toHaveBeenCalled();
    expect((await run()).status).toBe(503);
  });
  it("configuração de provedor ausente não vira reconciliação concluída", async () => {
    vi.stubEnv("WOOVI_APP_ID", "");
    const response = await run();
    expect(response.status).toBe(503);
    expect(await response.text()).not.toContain("WOOVI_NOT_CONFIGURED");
  });
  it.each(["http", "invalid", "network"])(
    "contabiliza falha %s sem retry nem dado privado na resposta",
    async (failure) => {
      state.pending = [pendente()];
      if (failure === "network")
        state.fetch.mockRejectedValue(new Error("private-provider-details"));
      else
        state.fetch.mockResolvedValue(
          new Response(
            JSON.stringify(failure === "invalid" ? {} : { error: "private-provider-details" }),
            { status: failure === "http" ? 500 : 200 },
          ),
        );
      const response = await run();
      expect(response.status).toBe(503);
      expect(await response.json()).toMatchObject({
        success: false,
        pix: { checked: 1, updated: 0, failed: 1 },
      });
      expect(state.fetch).toHaveBeenCalledTimes(1);
    },
  );
  it("falha de uma loja não oculta o resultado parcial nem interrompe as demais", async () => {
    state.shops = ["shop-a", "shop-b"].map((id) => ({
      id,
      plan: "starter",
      plan_status: "active",
      plan_cycle: "yearly",
      plan_expires_at: "2020-01-01T00:00:00Z",
    }));
    state.update.mockRejectedValueOnce(new Error("private-write-details"));
    const response = await run();
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({
      success: false,
      dunning: { updated: 1, failed: 1 },
    });
    expect(state.update).toHaveBeenCalledTimes(2);
  });
  it("registra o atraso depois dos 3 dias de carência (a carência é do banco) e responde 200", async () => {
    state.shops = [
      {
        id: "expired",
        plan: "pro",
        plan_status: "active",
        plan_cycle: "yearly",
        plan_expires_at: "2020-01-01T00:00:00Z",
      },
      {
        id: "grace",
        plan: "starter",
        plan_status: "active",
        plan_cycle: "monthly",
        plan_expires_at: new Date(Date.now() - 86400000).toISOString(),
      },
    ];
    const response = await run();
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ success: true });
    expect(state.update).toHaveBeenCalledTimes(1);
    expect(state.update).toHaveBeenCalledWith(
      expect.objectContaining({ shopId: "expired", status: "past_due", cycle: "yearly" }),
    );
    // condicional: só grava se a loja AINDA está ativa com este vencimento
    expect(state.update.mock.calls[0][0].atomico).toEqual({
      inicioPeriodo: "2020-01-01T00:00:00Z",
      fimPeriodo: "2020-01-01T00:00:00Z",
      esperado: { status: "active", vencimento: "2020-01-01T00:00:00Z" },
    });
  });
  it("fronteira da carência: 2 dias vencida não marca; 4 dias marca; só lojas ativas e vencidas", async () => {
    const dias = (n: number) => new Date(Date.now() - n * 86400000).toISOString();
    state.shops = [
      {
        id: "d2",
        plan: "pro",
        plan_status: "active",
        plan_cycle: "monthly",
        plan_expires_at: dias(2),
      },
      {
        id: "d4",
        plan: "pro",
        plan_status: "active",
        plan_cycle: "monthly",
        plan_expires_at: dias(4),
      },
      // já marcada como atrasada: não é selecionada de novo
      {
        id: "atrasada",
        plan: "pro",
        plan_status: "past_due",
        plan_cycle: "monthly",
        plan_expires_at: dias(10),
      },
      // vence no futuro: não é selecionada
      {
        id: "em-dia",
        plan: "pro",
        plan_status: "active",
        plan_cycle: "monthly",
        plan_expires_at: dias(-5),
      },
    ];
    expect((await run()).status).toBe(200);
    expect(state.update.mock.calls.map((c) => c[0].shopId)).toEqual(["d4"]);
  });
  it("envia os lembretes de cobrança e falha de lembrete não passa como sucesso", async () => {
    const { enviarLembretesCobranca } =
      await import("@/lib/financeiro/billing/lembretes-cobranca.server");
    const enviar = vi.mocked(enviarLembretesCobranca);
    enviar.mockClear();
    expect((await run()).status).toBe(200);
    expect(enviar).toHaveBeenCalledTimes(1);
    enviar.mockResolvedValueOnce({ verificadas: 1, enviados: 0, falhas: 1, semCanal: 0 });
    expect((await run()).status).toBe(503);
    enviar.mockRejectedValueOnce(new Error("fora"));
    const r = await run();
    expect(r.status).toBe(503);
    expect(await r.json()).toMatchObject({ lembretesIndisponiveis: true });
  });
  it("falha nos avisos de fim do teste não passa como sucesso", async () => {
    lembretesDoTeste.mockResolvedValueOnce({ verificadas: 1, enviados: 0, falhas: 1, semCanal: 0 });
    expect((await run()).status).toBe(503);
    lembretesDoTeste.mockRejectedValueOnce(new Error("fora"));
    const r = await run();
    expect(r.status).toBe(503);
    expect(await r.json()).toMatchObject({
      lembretesDoTesteIndisponiveis: true,
      lembretesIndisponiveis: false,
    });
  });
  it("aceita status ACTIVE confirmado sem criar cobrança nem mudar o plano", async () => {
    state.pending = [pendente()];
    state.fetch.mockResolvedValue(new Response(JSON.stringify({ charge: ativa("dz23-a") })));
    const response = await run();
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      success: true,
      pix: { checked: 1, updated: 0, failed: 0 },
    });
    expect(state.fetch).toHaveBeenCalledWith(
      "https://api.woovi.com/api/v1/charge/dz23-a",
      expect.objectContaining({ headers: { Authorization: "synthetic-provider" } }),
    );
    expect(state.fetch.mock.calls[0][1]).not.toHaveProperty("method", "POST");
    expect(state.update).not.toHaveBeenCalled();
  });
  // R17.2: QR substituído que a Woovi não invalidou continua pagável. A rota não
  // pode responder sucesso nesse caso (antes a falha só ia para o log).
  const qrSubstituido = () => ({
    id: "qr-antigo",
    shop_id: "shop-a",
    status: "cancelled",
    invalidar_na_woovi: true,
    correlation_id: "dz23-qr-antigo",
    amount_cents: 9900,
    gateway_charge_id: null,
    updated_at: "2020-01-01T00:00:00Z",
  });
  const woovi = (apagar: number) => (url: string, init?: RequestInit) =>
    Promise.resolve(
      init?.method === "DELETE"
        ? new Response("{}", { status: apagar })
        : Response.json({ charge: ativa("dz23-qr-antigo") }),
    );
  it("QR substituído invalidado na Woovi: a rotina tira a marca e responde sucesso", async () => {
    // modo estrito: a própria rotina grava invalidar_na_woovi = false
    state.gravar = true;
    const qr = qrSubstituido();
    state.pending = [qr];
    state.fetch.mockImplementation(woovi(200));
    const response = await run();
    expect(state.fetch).toHaveBeenCalledWith(
      "https://api.woovi.com/api/v1/charge/dz23-qr-antigo",
      expect.objectContaining({ method: "DELETE" }),
    );
    expect(await response.json()).toMatchObject({
      success: true,
      pix: { qrsPendentes: 0, invalidacaoFalhou: false },
    });
    expect(response.status).toBe(200);
    // a marca saiu do banco (não de uma mutação do teste)
    expect(qr.invalidar_na_woovi).toBe(false);
    // e a execução seguinte não tem mais o que invalidar nem chama a Woovi
    state.fetch.mockClear();
    const segunda = await run();
    expect(segunda.status).toBe(200);
    expect(state.fetch).not.toHaveBeenCalled();
  });
  it("QR substituído que a Woovi não invalidou: 503, não é sucesso, e a marca fica", async () => {
    state.gravar = true;
    const qr = qrSubstituido();
    state.pending = [qr];
    state.fetch.mockImplementation(woovi(500));
    const response = await run();
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({
      success: false,
      pix: { failed: 0, qrsPendentes: 1, invalidacaoFalhou: false },
    });
    expect(qr.invalidar_na_woovi).toBe(true);
  });
  it("invalidação que nem roda (leitura do banco falha) não é sucesso", async () => {
    const billing = await import("@/lib/financeiro/billing.server");
    const espiao = vi.spyOn(billing, "reconcilePendingPixCharges").mockResolvedValue({
      checked: 0,
      updated: 0,
      failed: 0,
      qrsPendentes: 0,
      invalidacaoFalhou: true,
      semAtivar: 0,
      retomadaFalhou: false,
    });
    const response = await run();
    espiao.mockRestore();
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({
      success: false,
      pix: { invalidacaoFalhou: true },
    });
  });

  it.each([{ semAtivar: 1 }, { retomadaFalhou: true }])(
    "Pix pago sem o plano ativado (%o) não é sucesso",
    async (parte) => {
      const billing = await import("@/lib/financeiro/billing.server");
      const espiao = vi.spyOn(billing, "reconcilePendingPixCharges").mockResolvedValue({
        checked: 0,
        updated: 0,
        failed: 0,
        qrsPendentes: 0,
        invalidacaoFalhou: false,
        semAtivar: 0,
        retomadaFalhou: false,
        ...parte,
      });
      const response = await run();
      espiao.mockRestore();
      expect(response.status).toBe(503);
      expect(await response.json()).toMatchObject({ success: false, pix: parte });
    },
  );

  it("não trata status desconhecido do provedor como pendente confirmado", async () => {
    state.pending = [pendente()];
    state.fetch.mockResolvedValue(new Response(JSON.stringify({ charge: { status: "UNKNOWN" } })));
    expect((await run()).status).toBe(503);
  });
});
