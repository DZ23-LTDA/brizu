/**
 * R64, A19 e V1: as ações da plataforma sobre um estabelecimento. Zero linhas mudadas vira erro na tela e NADA na
 * auditoria; o plano só muda por concessão registrada e entre os vendidos; revogar manda ao banco a assinatura que o
 * estabelecimento tem de fato. O efeito no acesso e na vitrine é provado no banco, em
 * tests/sql/suspensao-e-concessao-da-plataforma.sql.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { makeSupabaseMock } from "../setup/supabase-mock";

const LOJA = "3a674076-695b-4c1c-8350-96920ad25824";
const CONCESSAO = "0b8a6f7e-1c2d-4e5f-8a9b-0c1d2e3f4a5b";
const m = vi.hoisted(() => ({
  sb: null as null | ReturnType<typeof import("../setup/supabase-mock").makeSupabaseMock>,
  auditoria: vi.fn(async () => undefined),
}));

vi.mock("@tanstack/react-start", () => ({
  createServerFn: () => {
    let validar: (d: unknown) => unknown = (d) => d;
    const b = {
      middleware: () => b,
      validator: (v: (d: unknown) => unknown) => {
        validar = v;
        return b;
      },
      handler:
        (h: (a: { data: unknown; context: unknown }) => unknown) =>
        async (a: { data: unknown; context: unknown }) =>
          h({ data: validar(a.data), context: a.context }),
    };
    return b;
  },
}));
vi.mock("@/integrations/supabase/auth-middleware", () => ({ requireSupabaseAuth: {} }));
vi.mock("@/integrations/supabase/client.server", () => ({
  get supabaseAdmin() {
    return m.sb;
  },
}));
vi.mock("@/lib/plataforma/platform-audit.server", () => ({ logPlatformAudit: m.auditoria }));
vi.mock("@/lib/financeiro/stripe.server", () => ({ ambienteStripe: () => "sandbox" }));
vi.mock("@/lib/infra/logger", () => ({
  logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() },
}));

const lojas = await import("@/lib/plataforma/platform-shops.functions");
const centros = await import("@/lib/plataforma/platform-centers.functions");
const cobranca = await import("@/lib/plataforma/billing-override.functions");

const chamar = (fn: unknown, data: unknown, superAdmin = true) =>
  (fn as (a: unknown) => Promise<unknown>)({
    data,
    context: {
      supabase: makeSupabaseMock({}, { rpc: { has_role: () => superAdmin } }),
      userId: "plataforma-1",
      claims: { aal: "aal2" },
    },
  });

function banco(
  rpc: Record<string, () => unknown> = {},
  assinaturas: Array<Record<string, unknown>> = [],
) {
  m.sb = makeSupabaseMock(
    {
      subscription_overrides: [{ id: CONCESSAO, shop_id: LOJA }],
      stripe_subscriptions: assinaturas,
    },
    { gravar: true, rpc },
  );
}
const recusa = (message: string) => () => ({ data: null, error: { message } });

beforeEach(() => {
  m.auditoria.mockClear();
  banco({
    brizu_tirar_do_ar: () => "2026-12-25T00:00:00Z",
    brizu_devolver_ao_ar: () => null,
    brizu_criar_override: () => ({ id: CONCESSAO, old_plan: "starter" }),
    brizu_revogar_override: () => ({ plan: "free" }),
  });
});

const MEDIDAS = [
  [
    "suspender",
    lojas.platformSuspendShop,
    { reason: "denúncia" },
    "brizu_tirar_do_ar",
    "suspensao",
  ],
  ["reativar", lojas.platformReactivateShop, {}, "brizu_devolver_ao_ar", "suspensao"],
  [
    "ocultar",
    centros.platformToggleMarketplace,
    { visible: false, reason: "denúncia" },
    "brizu_tirar_do_ar",
    "ocultacao",
  ],
  [
    "mostrar",
    centros.platformToggleMarketplace,
    { visible: true },
    "brizu_devolver_ao_ar",
    "ocultacao",
  ],
] as const;

describe.each(MEDIDAS)("%s", (_nome, fn, extra, rpc, medida) => {
  it("chama a função do banco, não grava a loja direto e audita depois", async () => {
    await expect(chamar(fn, { shop_id: LOJA, ...extra })).resolves.toEqual({ ok: true });
    expect(m.sb!.chamadasRpc).toEqual([
      {
        nome: rpc,
        args: expect.objectContaining({ _shop_id: LOJA, _medida: medida }),
      },
    ]);
    expect(m.sb!.chamadas).toEqual([]);
    expect(m.auditoria).toHaveBeenCalledTimes(1);
  });

  it("nada mudou: erro para a tela e nada na auditoria", async () => {
    banco({ [rpc]: recusa("nada_a_mudar") });
    await expect(chamar(fn, { shop_id: LOJA, ...extra })).rejects.toThrow("Nada foi alterado");
    expect(m.auditoria).not.toHaveBeenCalled();
  });

  it("só super_admin", async () => {
    await expect(chamar(fn, { shop_id: LOJA, ...extra }, false)).rejects.toThrow("super_admin");
    expect(m.sb!.chamadasRpc).toEqual([]);
  });
});

it("tirar do ar sem motivo é recusado antes do banco", async () => {
  await expect(chamar(lojas.platformSuspendShop, { shop_id: LOJA, reason: " " })).rejects.toThrow();
  await expect(
    chamar(centros.platformToggleMarketplace, { shop_id: LOJA, visible: false }),
  ).rejects.toThrow();
  expect(m.sb!.chamadasRpc).toEqual([]);
});

describe("trocar plano", () => {
  const troca = { shop_id: LOJA, reason: "acordo comercial" };

  it("é uma concessão registrada, com o plano anterior na auditoria", async () => {
    await chamar(lojas.platformChangeShopPlan, { ...troca, new_plan: "premium" });
    expect(m.sb!.chamadasRpc).toEqual([
      {
        nome: "brizu_criar_override",
        args: expect.objectContaining({ _new_plan: "premium", _action: "change_plan" }),
      },
    ]);
    expect(m.auditoria).toHaveBeenCalledWith(
      expect.objectContaining({
        metadata: { from: "starter", to: "premium", override_id: CONCESSAO },
      }),
    );
  });

  it.each(["free", "growth", "business", "vitalicio", ""])(
    "recusa %s, que não é vendido",
    async (new_plan) => {
      await expect(chamar(lojas.platformChangeShopPlan, { ...troca, new_plan })).rejects.toThrow();
      expect(m.sb!.chamadasRpc).toEqual([]);
    },
  );
});

describe("revogar concessão", () => {
  const pedido = { id: CONCESSAO, reason: "fim da cortesia" };
  const assinatura = (parcial: Record<string, unknown>) => ({
    shop_id: LOJA,
    environment: "live",
    created_at: "2026-12-01T00:00:00Z",
    ...parcial,
  });

  it("sem assinatura: o banco decide entre o Pix vigente e o gratuito", async () => {
    await expect(chamar(cobranca.revokeOverride, pedido)).resolves.toEqual({ ok: true });
    expect(m.sb!.chamadasRpc[0]).toEqual({
      nome: "brizu_revogar_override",
      args: {
        _override_id: CONCESSAO,
        _motivo: "fim da cortesia",
        _por: "plataforma-1",
        _ambientes: ["live", "sandbox"],
        _assinatura: null,
        _preco: null,
        _situacao: null,
        _plano: null,
        _ciclo: null,
      },
    });
    expect(m.auditoria).toHaveBeenCalledTimes(1);
  });

  it("com assinatura: manda o plano do preço, e a ativa vence a atrasada", async () => {
    banco({ brizu_revogar_override: () => ({ plan: "pro" }) }, [
      assinatura({
        stripe_subscription_id: "sub_velha",
        price_id: "starter_monthly",
        status: "past_due",
        created_at: "2026-12-20T00:00:00Z",
      }),
      assinatura({ stripe_subscription_id: "sub_ok", price_id: "pro_yearly", status: "active" }),
    ]);
    await chamar(cobranca.revokeOverride, pedido);
    expect(m.sb!.chamadasRpc[0]!.args).toMatchObject({
      _assinatura: "sub_ok",
      _preco: "pro_yearly",
      _situacao: "active",
      _plano: "pro",
      _ciclo: "yearly",
    });
  });

  it("a assinatura mudou no meio: lê de novo e tenta; se não parar de mudar, erro", async () => {
    let vezes = 0;
    banco({
      brizu_revogar_override: () =>
        ++vezes === 1 ? recusa("assinatura_mudou")() : { plan: "free" },
    });
    await chamar(cobranca.revokeOverride, pedido);
    expect(vezes).toBe(2);
    m.auditoria.mockClear();
    banco({ brizu_revogar_override: recusa("assinatura_mudou") });
    await expect(chamar(cobranca.revokeOverride, pedido)).rejects.toThrow("Nada foi alterado");
    expect(m.sb!.chamadasRpc).toHaveLength(3);
    expect(m.auditoria).not.toHaveBeenCalled();
  });

  it.each([
    ["concessao_ja_revogada", "já foi revogada"],
    ["plano_da_assinatura_desconhecido", "não está no catálogo"],
  ])("%s vira frase na tela, sem auditoria", async (erro, frase) => {
    banco({ brizu_revogar_override: recusa(erro) });
    await expect(chamar(cobranca.revokeOverride, pedido)).rejects.toThrow(frase);
    expect(m.auditoria).not.toHaveBeenCalled();
  });
});

it("concessão vencida é encerrada pela rotina; só espera a carência o plano de quem nunca assinou", async () => {
  const dias = (n: number) => new Date(Date.now() - n * 86_400_000).toISOString();
  const linha = (id: string, action: string, vencida: number, shop_id = LOJA) => ({
    id,
    shop_id,
    active: true,
    action,
    expires_at: dias(vencida),
  });
  m.sb = makeSupabaseMock(
    {
      subscription_overrides: [
        linha("plano-velho", "grant", 4),
        linha("plano-na-carencia", "grant", 1),
        linha("bloqueio", "block", 1),
        linha("assinatura-cancelada", "grant", 1, "loja-que-assinou"),
        linha("no-prazo", "grant", -5),
      ],
      stripe_subscriptions: [
        { shop_id: "loja-que-assinou", status: "canceled", environment: "live" },
      ],
    },
    { gravar: true, rpc: { brizu_revogar_override: () => ({ plan: "free" }) } },
  );
  const { encerrarVencidas } = await import("@/lib/plataforma/concessao.server");
  await expect(encerrarVencidas()).resolves.toEqual({ encerradas: 3, falhas: 0 });
  expect(m.sb.chamadasRpc.map((c) => (c.args as { _override_id: string })._override_id)).toEqual([
    "plano-velho",
    "bloqueio",
    "assinatura-cancelada",
  ]);
});

it("as listas da cobrança leem pelo servidor, não pela sessão", async () => {
  m.sb = makeSupabaseMock({
    subscription_overrides: [{ id: CONCESSAO, shop_id: LOJA, granted_at: "2026-12-01" }],
    shops: [{ id: LOJA, name: "Loja", created_at: "2026-12-01" }],
  });
  await expect(chamar(cobranca.listOverrides, undefined)).resolves.toMatchObject({
    items: [{ id: CONCESSAO }],
  });
  await expect(chamar(cobranca.listShopsForBilling, undefined)).resolves.toMatchObject({
    items: [{ id: LOJA }],
  });
});
