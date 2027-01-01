import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { makeSupabaseMock } from "../setup/supabase-mock";

// A Sofia por dentro no relógio da LOJA: perfil do cliente, painel de impacto e sugestões do dia.
// São 23:30 de 30 de novembro em Manaus; em Brasília já é 1º de dezembro.

const m = vi.hoisted(() => ({ sb: null as unknown }));

vi.mock("@tanstack/react-start", () => ({
  createServerFn: () => {
    const b = { middleware: () => b, validator: () => b, handler: (h: unknown) => h };
    return b;
  },
}));
vi.mock("@tanstack/react-router", () => ({ createFileRoute: () => (o: unknown) => o }));
vi.mock("@/integrations/supabase/auth-middleware", () => ({ requireSupabaseAuth: {} }));
vi.mock("@/integrations/supabase/client.server", () => ({
  get supabaseAdmin() {
    return m.sb;
  },
}));
vi.mock("@/lib/infra/rate-limit.server", () => ({
  checkRateLimit: () => Promise.resolve({ allowed: true }),
  getClientIp: () => "ip",
  tooManyRequests: vi.fn(),
}));
vi.mock("@/lib/seguranca/assinatura.server", () => ({ conferirSegredoDoPedido: () => "ok" }));

const { buildSofiaCustomerProfile } = await import("@/lib/sofia/sofia-customer-profile.server");
const { getSofiaImpactMetrics } = await import("@/lib/sofia/sofia-impact.functions");
const { Route } = await import("@/routes/api/public/hooks/sofia-auto-insights");

const LOJAS = [
  { id: "loja-m", name: "Manaus", owner_id: "d-1", timezone: "America/Manaus" },
  { id: "loja-b", name: "Brasília", owner_id: "d-2", timezone: "America/Sao_Paulo" },
];

beforeEach(() => {
  vi.useFakeTimers({ now: new Date("2026-12-01T03:30:00Z") });
});
afterEach(() => {
  vi.useRealTimers();
});

describe("Sofia no relógio da loja", () => {
  it("perfil do cliente: dia e período preferidos", () => {
    // segunda-feira, 17:30 em Manaus e 18:30 em Brasília
    const history = [{ starts_at: "2026-11-23T21:30:00Z", status: "completed" }];
    expect(buildSofiaCustomerProfile({ fuso: "America/Manaus", history })).toMatchObject({
      preferred_weekday: 1,
      preferred_period: "afternoon",
    });
    expect(buildSofiaCustomerProfile({ fuso: "America/Sao_Paulo", history })).toMatchObject({
      preferred_period: "evening",
    });
    // segunda, 23:30 em Manaus; em Brasília já é terça
    const tarde = [{ starts_at: "2026-11-24T03:30:00Z", status: "completed" }];
    expect(buildSofiaCustomerProfile({ fuso: "America/Manaus", history: tarde })).toMatchObject({
      preferred_weekday: 1,
    });
  });

  it("impacto: o dia da série e a madrugada são os da loja", async () => {
    const sb = makeSupabaseMock(
      {
        shops: LOJAS,
        sofia_actions: [
          {
            id: "a-1",
            shop_id: "loja-m",
            kind: "appointment_create",
            status: "succeeded",
            // 21:30 do dia 29 em Manaus: ainda não é madrugada; em Brasília são 22:30
            executed_at: "2026-11-30T01:30:00Z",
            appointment_id: "ag-1",
            appointments: { price: 80 },
          },
          {
            id: "a-2",
            shop_id: "loja-m",
            kind: "appointment_create",
            status: "succeeded",
            // 23:30 do dia 29 em Manaus; em Brasília já é dia 30
            executed_at: "2026-11-30T03:30:00Z",
            appointment_id: "ag-2",
            appointments: { price: 50 },
          },
        ],
      },
      { gravar: true },
    );
    const r = await (
      getSofiaImpactMetrics as unknown as (a: unknown) => Promise<{
        serieDiaria: Array<{ date: string }>;
        faturamentoMadrugada: number;
      }>
    )({ data: { shopId: "loja-m" }, context: { supabase: sb } });
    expect(r.serieDiaria.map((d) => d.date)).toEqual(["2026-11-29"]);
    expect(r.faturamentoMadrugada).toBe(50);
  });

  it("sugestões do dia: não repete no mesmo dia da LOJA", async () => {
    const jaFeita = (shop_id: string) => ({
      id: `s-${shop_id}`,
      shop_id,
      kind: "campaign_low_occupancy",
      created_at: "2026-11-30T12:00:00Z",
    });
    const sb = makeSupabaseMock(
      {
        shops: LOJAS,
        client_intelligence: [],
        appointments: [],
        sofia_actions: [jaFeita("loja-m"), jaFeita("loja-b")],
      },
      { gravar: true },
    );
    m.sb = sb;
    const rota = Route as unknown as {
      server: { handlers: { POST: (a: { request: Request }) => Promise<Response> } };
    };
    const resposta = await rota.server.handlers.POST({
      request: new Request("https://x.test", { method: "POST" }),
    });
    const { results } = (await resposta.json()) as {
      results: Array<{ shopId: string; created: number }>;
    };
    // em Manaus ainda é dia 30 (já sugeriu); em Brasília já é dia 1º
    // a rotina percorre as lojas por id (as páginas da leitura)
    expect(results.map((r) => [r.shopId, r.created])).toEqual([
      ["loja-b", 1],
      ["loja-m", 0],
    ]);
    expect(sb.tabelas.sofia_actions!.at(-1)).toMatchObject({
      payload: { message: "Estamos com horários abertos. Quer marcar o seu?" },
    });
  });
});
