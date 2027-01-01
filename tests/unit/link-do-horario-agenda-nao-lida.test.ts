/**
 * Link de remarcação do cliente: não conseguir ler a agenda é falha, nunca
 * "não há horário neste dia".
 */
import { describe, expect, it, vi } from "vitest";

const computeShopAvailability = vi.hoisted(() => vi.fn());
vi.mock("@/integrations/supabase/client.server", () => ({
  supabaseAdmin: {
    rpc: vi.fn(async () => ({ data: { shop_id: "loja-1" }, error: null })),
  },
}));
vi.mock("@/lib/availability.server", () => ({
  computeShopAvailability,
  opcoesDaRemarcacao: () => ({ shopId: "loja-1", dateISO: "2099-01-05" }),
}));
vi.mock("@/lib/infra/rate-limit.server", () => ({
  checkRateLimit: vi.fn(async () => ({ allowed: true })),
  getClientIp: () => "203.0.113.1",
}));
vi.mock("@/lib/seguranca/assinatura.server", () => ({ pseudonimo: () => "ip" }));
vi.mock("@/lib/infra/logger", () => ({ logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn() } }));

const { responderPeloLink } = await import("@/lib/link-do-horario-rota.server");

const pedirHorarios = () =>
  responderPeloLink(
    new Request("https://brizu.app/api/public/horario", {
      method: "POST",
      body: JSON.stringify({
        acao: "horarios",
        token: "abcdefghijklmnopqrstuvwxyz",
        dia: "2099-01-05",
      }),
    }),
  );

describe("link do horário: horários do dia", () => {
  it("agenda não lida: a resposta é de falha, sem lista vazia", async () => {
    computeShopAvailability.mockResolvedValueOnce({
      slots: [],
      notes: ["availability_dependency_error"],
    });
    const r = await pedirHorarios();
    expect(r.status).toBe(500);
    expect(await r.text()).toBe("");
  });

  it("dia lido e sem horário: lista vazia", async () => {
    computeShopAvailability.mockResolvedValueOnce({ slots: [], notes: ["closed"] });
    const r = await pedirHorarios();
    expect(await r.json()).toEqual({ situacao: "horarios", horarios: [] });
  });
});
