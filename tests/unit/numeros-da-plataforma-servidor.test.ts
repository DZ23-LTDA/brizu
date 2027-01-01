import { beforeEach, describe, expect, it, vi } from "vitest";

/*
 * As duas leituras da plataforma (R63, 20261124003592): a autorização vem antes do banco, a soma vem pronta
 * da rotina e a leitura que falha PARA, em vez de virar zero na tela.
 */
const banco = vi.hoisted(() => ({
  superAdmin: true,
  lojas: [] as Array<{ id: string; name: string; owner_id?: string }>,
  rpc: {} as Record<string, { data: unknown; error: { message: string } | null }>,
  faixa: [] as number[],
  pedidos: [] as Array<{ nome: string; args: unknown }>,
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
      handler: (h: (a: { data: unknown; context: unknown }) => unknown) => async (data?: unknown) =>
        h({ data: validar(data), context: { userId: "u" } }),
    };
    return b;
  },
}));
vi.mock("@/integrations/supabase/auth-middleware", () => ({ requireSupabaseAuth: {} }));
vi.mock("@/lib/plataforma/platform-audit.server", () => ({ logPlatformAudit: vi.fn() }));
vi.mock("@/lib/plataforma/platform-auth.server", () => ({
  assertSuperAdmin: async () => {
    if (!banco.superAdmin) throw new Error("forbidden");
  },
}));
vi.mock("@/integrations/supabase/client.server", () => {
  const lojas: Record<string, unknown> = {
    then: (r: (v: unknown) => void) => r({ data: banco.lojas, error: null, count: 120 }),
  };
  for (const m of ["select", "order"]) lojas[m] = () => lojas;
  lojas.range = (de: number, ate: number) => {
    banco.faixa = [de, ate];
    return lojas;
  };
  return {
    supabaseAdmin: {
      from: () => lojas,
      rpc: async (nome: string, args: unknown) => {
        banco.pedidos.push({ nome, args });
        return banco.rpc[nome];
      },
    },
  };
});

const { platformListShopsEnriched } = await import("@/lib/plataforma/platform-centers.functions");
const { platformAnalyticsOverview } = await import("@/lib/plataforma/platform-ops.functions");
const listar = platformListShopsEnriched as unknown as (d?: {
  page: number;
}) => Promise<{ items: unknown[] }>;
const resumir = platformAnalyticsOverview as unknown as () => Promise<{ counts: unknown }>;

const NUMEROS = {
  shop_id: "a",
  dona_email: "dona@exemplo.test",
  dona_ultimo_login: "2026-12-01T00:00:00Z",
  profissionais: 2,
  clientes: 1500,
  atendimentos: 1100,
  receitas_centavos: 1000,
  devolucoes_centavos: 4000,
};

beforeEach(() => {
  banco.superAdmin = true;
  banco.pedidos = [];
  banco.lojas = [
    { id: "a", name: "A", owner_id: "dona" },
    { id: "apagada", name: "B" },
  ];
  banco.rpc = {
    brizu_acessos_sem_o_suporte: { data: [], error: null },
    brizu_plataforma_numeros_das_lojas: { data: [NUMEROS], error: null },
    brizu_plataforma_resumo: { data: null, error: { message: "banco caiu" } },
  };
});

describe("números da plataforma no servidor", () => {
  it("a página pedida vem com os números dela; o que o banco não devolveu fica sem dados", async () => {
    await expect(listar({ page: 3 })).resolves.toEqual({
      total: 120,
      por_pagina: 50,
      items: [
        {
          id: "a",
          name: "A",
          owner_id: "dona",
          owner_email: "dona@exemplo.test",
          owner_last_sign_in: "2026-12-01T00:00:00Z",
          professionals_count: 2,
          clients_count: 1500,
          appointments_count: 1100,
          revenue_cents: -3000,
        },
        {
          id: "apagada",
          name: "B",
          owner_email: null,
          owner_last_sign_in: null,
          professionals_count: null,
          clients_count: null,
          appointments_count: null,
          revenue_cents: null,
        },
      ],
    });
    expect(banco.faixa).toEqual([100, 149]);
    expect(banco.pedidos[0]).toEqual({
      nome: "brizu_plataforma_numeros_das_lojas",
      args: { _lojas: ["a", "apagada"] },
    });
  });

  it("leitura que falha para as duas, nunca vira zero", async () => {
    banco.rpc.brizu_plataforma_numeros_das_lojas = { data: null, error: { message: "banco caiu" } };
    await expect(listar()).rejects.toThrow("Não foi possível ler os números");
    await expect(resumir()).rejects.toThrow("Não foi possível ler os números");
  });

  it("quem não é super_admin não chega ao banco", async () => {
    banco.superAdmin = false;
    await expect(listar()).rejects.toThrow("forbidden");
    await expect(resumir()).rejects.toThrow("forbidden");
    expect(banco.pedidos).toEqual([]);
  });
});
