/**
 * Estado da assinatura (src/lib/financeiro/billing/subscription-state.server.ts) por
 * COMPORTAMENTO (correção 11): a função REAL updateSubscriptionState e as
 * barreiras de checkout, com o Supabase simulado (mock único, modo estrito).
 *
 * Fronteira: a RPC public.brizu_gravar_estado_assinatura é simulada — aqui se
 * prova o que o servidor ENVIA a ela e como trata a resposta (gravado,
 * skipped, falha, auditoria). A regra da gravação condicional e versionada em
 * si é do banco e tem verificação executável em
 * supabase/verificacoes/estado-assinatura-atomico.sql.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { makeSupabaseMock, type TableFixtures } from "../setup/supabase-mock";

const estado = vi.hoisted(() => ({
  sb: null as null | ReturnType<typeof import("../setup/supabase-mock").makeSupabaseMock>,
  // resposta da RPC atômica
  gravacao: { data: [{ gravado: true, vencimento: "2027-01-10T12:00:00.000Z" }], error: null } as {
    data: unknown;
    error: unknown;
  },
}));

vi.mock("@/integrations/supabase/client.server", () => ({
  get supabaseAdmin() {
    return estado.sb;
  },
}));
vi.mock("@/lib/infra/logger", () => ({
  logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() },
}));

import {
  assinaturaStripeEmVigor,
  ERRO_AUDITORIA,
  liberarMeio,
  pixEmDiaAte,
  reservarMeio,
  stripePodeCobrar,
  toBillingCycle,
  updateSubscriptionState,
} from "@/lib/financeiro/billing/subscription-state.server";

const LOJA = "loja-1";

function montar(
  extra: TableFixtures = {},
  rpc: Record<string, (a: unknown) => unknown> = {},
  erros = {},
) {
  estado.sb = makeSupabaseMock(
    { integration_logs: [], stripe_subscriptions: [], shops: [], ...extra },
    {
      gravar: true,
      erros,
      rpc: { brizu_gravar_estado_assinatura: () => estado.gravacao, ...rpc },
    },
  );
  return estado.sb;
}
const argsGravacao = () =>
  estado.sb!.chamadasRpc.find((c) => c.nome === "brizu_gravar_estado_assinatura")?.args as Record<
    string,
    unknown
  >;
const auditoria = () => estado.sb!.tabelas.integration_logs ?? [];

const BASE = {
  shopId: LOJA,
  status: "active" as const,
  plan: "pro",
  cycle: "monthly" as const,
  gateway: "stripe" as const,
  expiresAt: "2026-12-10T12:00:00.000Z",
};

beforeEach(() => {
  estado.gravacao = {
    data: [{ gravado: true, vencimento: "2027-01-10T12:00:00.000Z" }],
    error: null,
  };
  montar();
});

describe("updateSubscriptionState: o que vai para a gravação atômica", () => {
  it("com `atomico` (Stripe): período, versão, esperado e origem viram os argumentos da RPC", async () => {
    await updateSubscriptionState({
      ...BASE,
      atomico: {
        inicioPeriodo: "2026-12-01T00:00:00.000Z",
        fimPeriodo: "2027-01-01T00:00:00.000Z",
        versao: "2026-12-05T10:00:00.000Z",
        rebaixarSoDaOrigem: "stripe",
      },
    });
    expect(argsGravacao()).toEqual({
      _shop_id: LOJA,
      _status: "active",
      _plan: "pro",
      _cycle: "monthly",
      _inicio_periodo: "2026-12-01T00:00:00.000Z",
      _fim_periodo: "2027-01-01T00:00:00.000Z",
      _esperado_status: null,
      _esperado_vencimento: null,
      _versao: "2026-12-05T10:00:00.000Z",
      _origem: "stripe",
      _rebaixar_so_da_origem: "stripe",
    });
  });

  it("sem `atomico` (Pix/manual): vencimento = expiresAt e SEM versão (não descarta pagamento legítimo)", async () => {
    await updateSubscriptionState({ ...BASE, gateway: "woovi" });
    expect(argsGravacao()).toMatchObject({
      _inicio_periodo: BASE.expiresAt,
      _fim_periodo: BASE.expiresAt,
      _versao: null,
      _esperado_status: null,
      _rebaixar_so_da_origem: null,
      _origem: "woovi",
    });
  });

  it("nenhum caminho grava shops direto: só a RPC (e a auditoria)", async () => {
    await updateSubscriptionState({ ...BASE, gateway: "manual" });
    expect(estado.sb!.chamadas.filter((c) => c.operacao !== "select")).toEqual([
      expect.objectContaining({ tabela: "integration_logs", operacao: "insert" }),
    ]);
  });
});

describe("updateSubscriptionState: resposta da gravação", () => {
  it("gravou: auditoria com o vencimento DECIDIDO PELO BANCO (não o pedido)", async () => {
    await expect(
      updateSubscriptionState({ ...BASE, metadata: { eventId: "evt_1" } }),
    ).resolves.toEqual({ success: true });
    expect(auditoria()).toEqual([
      expect.objectContaining({
        shop_id: LOJA,
        provider: "stripe",
        kind: "billing",
        event: "subscription_state_changed",
        status: "ok",
        payload: expect.objectContaining({
          status: "active",
          expiresAt: "2027-01-10T12:00:00.000Z",
          eventId: "evt_1",
        }),
      }),
    ]);
  });

  it("status que não é 'active' fica como aviso na auditoria", async () => {
    await updateSubscriptionState({ ...BASE, status: "past_due" });
    expect(auditoria()[0]).toMatchObject({ status: "warn" });
  });

  it("loja mudou desde a leitura (esperado/versão/origem): skipped, sem auditoria", async () => {
    for (const atomico of [
      { inicioPeriodo: null, fimPeriodo: null, esperado: { status: "active", vencimento: "x" } },
      { inicioPeriodo: null, fimPeriodo: null, versao: "2026-12-05T10:00:00.000Z" },
      { inicioPeriodo: null, fimPeriodo: null, rebaixarSoDaOrigem: "stripe" as const },
    ]) {
      montar();
      estado.gravacao = { data: [{ gravado: false }], error: null };
      await expect(updateSubscriptionState({ ...BASE, atomico })).resolves.toEqual({
        success: false,
        skipped: true,
      });
      expect(auditoria()).toEqual([]);
    }
  });

  it("nada gravado SEM condição pedida (Pix/manual): falha — não é um 'skipped' silencioso", async () => {
    estado.gravacao = { data: [{ gravado: false }], error: null };
    await expect(updateSubscriptionState({ ...BASE, gateway: "woovi" })).rejects.toThrow(
      "SUBSCRIPTION_STATE_PERSIST_FAILED",
    );
    // atomico sem nenhuma condição também falha
    await expect(
      updateSubscriptionState({ ...BASE, atomico: { inicioPeriodo: null, fimPeriodo: null } }),
    ).rejects.toThrow("SUBSCRIPTION_STATE_PERSIST_FAILED");
    expect(auditoria()).toEqual([]);
  });

  it("RPC com erro ou sem resposta: falha e não audita", async () => {
    for (const r of [
      { data: null, error: { message: "privado" } },
      { data: null, error: null },
      { data: [], error: null },
    ]) {
      montar();
      estado.gravacao = r;
      await expect(updateSubscriptionState(BASE)).rejects.toThrow(
        "SUBSCRIPTION_STATE_PERSIST_FAILED",
      );
      expect(auditoria()).toEqual([]);
    }
  });

  it("resposta em objeto (não lista) também é aceita", async () => {
    estado.gravacao = { data: { gravado: true, vencimento: null }, error: null };
    await expect(updateSubscriptionState(BASE)).resolves.toEqual({ success: true });
  });

  it("gravou mas a auditoria falhou: erro próprio (a loja mudou, a trilha não)", async () => {
    montar({}, {}, { "integration_logs.insert": { message: "privado" } });
    await expect(updateSubscriptionState(BASE)).rejects.toThrow(ERRO_AUDITORIA);
  });
});

describe("toBillingCycle", () => {
  it("ciclo desconhecido cai no mais curto (nunca estende validade)", () => {
    expect(toBillingCycle("yearly")).toBe("yearly");
    expect(toBillingCycle("sixMonth")).toBe("sixMonth");
    for (const v of ["monthly", "anual", null, undefined, ""])
      expect(toBillingCycle(v)).toBe("monthly");
  });
});

describe("barreiras de checkout", () => {
  const sub = (o: Record<string, unknown>) => ({
    id: `s-${Math.random()}`,
    shop_id: LOJA,
    environment: "live",
    status: "active",
    created_at: "2026-01-01T00:00:00.000Z",
    ...o,
  });

  it("assinatura Stripe em vigor: só do ambiente pedido; unpaid/paused/past_due também contam", async () => {
    for (const status of ["active", "trialing", "past_due", "unpaid", "paused"]) {
      montar({ stripe_subscriptions: [sub({ status })] });
      expect(await assinaturaStripeEmVigor(LOJA, "live"), status).toBe(true);
      expect(await assinaturaStripeEmVigor(LOJA, "sandbox"), status).toBe(false);
    }
    for (const status of ["canceled", "incomplete_expired"]) {
      montar({ stripe_subscriptions: [sub({ status })] });
      expect(await assinaturaStripeEmVigor(LOJA, "live"), status).toBe(false);
    }
    montar({ stripe_subscriptions: [sub({ shop_id: "outra" })] });
    expect(await assinaturaStripeEmVigor(LOJA, "live")).toBe(false);
  });

  it("assinatura de quem deixou de ser a dona só para de impedir com o fim confirmado", async () => {
    const barreiras = async (o: Record<string, unknown>) => {
      montar({
        shops: [{ id: LOJA, owner_id: "bia" }],
        stripe_subscriptions: [sub({ user_id: "ana", cancel_at_period_end: true, ...o })],
      });
      return [await assinaturaStripeEmVigor(LOJA, "live"), await stripePodeCobrar(LOJA, "live")];
    };
    expect(await barreiras({})).toEqual([false, false]);
    expect(await barreiras({ cancel_at_period_end: false })).toEqual([true, true]);
    expect(await barreiras({ status: "past_due" })).toEqual([true, true]);
    expect(await barreiras({ user_id: "bia" })).toEqual([true, true]);
  });

  it("Stripe pode cobrar: o live sempre conta (mesmo em sandbox); incomplete só nas últimas 24 h", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-10T12:00:00.000Z"));
    try {
      montar({ stripe_subscriptions: [sub({ environment: "live" })] });
      expect(await stripePodeCobrar(LOJA, "sandbox")).toBe(true);
      montar({ stripe_subscriptions: [sub({ environment: "sandbox" })] });
      expect(await stripePodeCobrar(LOJA, "live")).toBe(false);
      expect(await stripePodeCobrar(LOJA, "sandbox")).toBe(true);
      montar({
        stripe_subscriptions: [
          sub({ status: "incomplete", created_at: "2026-12-10T00:00:00.000Z" }),
        ],
      });
      expect(await stripePodeCobrar(LOJA, "live")).toBe(true);
      montar({
        stripe_subscriptions: [
          sub({ status: "incomplete", created_at: "2026-12-08T00:00:00.000Z" }),
        ],
      });
      expect(await stripePodeCobrar(LOJA, "live")).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it("falha ao consultar: erro (a barreira não abre por engano)", async () => {
    montar({}, {}, { "stripe_subscriptions.select": { message: "fora" } });
    await expect(assinaturaStripeEmVigor(LOJA, "live")).rejects.toThrow(
      "CHECKOUT_INTENCAO_INDISPONIVEL",
    );
    await expect(stripePodeCobrar(LOJA, "live")).rejects.toThrow("CHECKOUT_INTENCAO_INDISPONIVEL");
  });

  it("reserva do meio: só true do banco reserva; erro não reserva", async () => {
    const ate = new Date("2026-12-10T13:00:00.000Z");
    montar({}, { brizu_reservar_meio: () => true });
    expect(await reservarMeio(LOJA, "woovi", "dono-1", ate)).toBe(true);
    expect(estado.sb!.chamadasRpc.at(-1)).toEqual({
      nome: "brizu_reservar_meio",
      args: { _shop_id: LOJA, _gateway: "woovi", _dono: "dono-1", _ate: ate.toISOString() },
    });
    montar({}, { brizu_reservar_meio: () => false });
    expect(await reservarMeio(LOJA, "stripe", "dono-1", ate)).toBe(false);
    montar({}, { brizu_reservar_meio: () => ({ data: null, error: { message: "x" } }) });
    await expect(reservarMeio(LOJA, "stripe", "dono-1", ate)).rejects.toThrow(
      "CHECKOUT_INTENCAO_INDISPONIVEL",
    );
  });

  it("liberar o meio: chama a RPC; falha só registra (não derruba)", async () => {
    montar({}, { brizu_liberar_meio: () => null });
    await liberarMeio(LOJA, "dono-1");
    expect(estado.sb!.chamadasRpc.at(-1)).toEqual({
      nome: "brizu_liberar_meio",
      args: { _shop_id: LOJA, _dono: "dono-1" },
    });
    montar({}, { brizu_liberar_meio: () => ({ data: null, error: { message: "x" } }) });
    await expect(liberarMeio(LOJA, "dono-1")).resolves.toBeUndefined();
  });
});

describe("Pix em dia (cartão recusado enquanto o Pix cobre)", () => {
  const loja = (o: Record<string, unknown>) => ({
    id: LOJA,
    plan_status: "active",
    plan_expires_at: "2099-01-01T00:00:00.000Z",
    plan_origem: "woovi",
    ...o,
  });
  afterEach(() => vi.useRealTimers());

  it("Pix (ou origem antiga desconhecida) ativo e cobrindo hoje: devolve o vencimento", async () => {
    for (const origem of ["woovi", null]) {
      montar({ shops: [loja({ plan_origem: origem })] }, { brizu_pix_cobre_hoje: () => true });
      expect(await pixEmDiaAte(LOJA), String(origem)).toBe("2099-01-01T00:00:00.000Z");
    }
    montar({ shops: [loja({ plan_expires_at: null })] }, { brizu_pix_cobre_hoje: () => true });
    expect(await pixEmDiaAte(LOJA)).toBe("sem_prazo");
  });

  it("origem Stripe/manual, status sem acesso, vencido ou sem Pix cobrindo: null", async () => {
    const casos = [
      loja({ plan_origem: "stripe" }),
      loja({ plan_origem: "manual" }),
      loja({ plan_status: "past_due" }),
      loja({ plan_expires_at: "2020-01-01T00:00:00.000Z" }),
    ];
    for (const l of casos) {
      montar({ shops: [l] }, { brizu_pix_cobre_hoje: () => true });
      expect(await pixEmDiaAte(LOJA), JSON.stringify(l)).toBeNull();
    }
    montar({ shops: [loja({})] }, { brizu_pix_cobre_hoje: () => false });
    expect(await pixEmDiaAte(LOJA)).toBeNull();
    montar({ shops: [] }, { brizu_pix_cobre_hoje: () => true });
    expect(await pixEmDiaAte(LOJA)).toBeNull();
  });

  it("falha ao consultar a loja ou a cobertura: erro (não libera o cartão por engano)", async () => {
    montar({ shops: [loja({})] }, {}, { "shops.select": { message: "fora" } });
    await expect(pixEmDiaAte(LOJA)).rejects.toThrow("PIX_STATUS_UNAVAILABLE");
    montar(
      { shops: [loja({})] },
      { brizu_pix_cobre_hoje: () => ({ data: null, error: { message: "fora" } }) },
    );
    await expect(pixEmDiaAte(LOJA)).rejects.toThrow("PIX_STATUS_UNAVAILABLE");
  });
});
