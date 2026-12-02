import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { makeSupabaseMock } from "../setup/supabase-mock";

/*
 * Gancho de cron do pedido de avaliação (src/routes/api/public/hooks/
 * review-requests.ts) rodando de verdade, com o mock único do Supabase e a
 * entrega da Evolution simulada. Decisão do orquestrador (2026-12-02): o
 * número vai com o 55, como na avaliação disparada pela tela; a Evolution
 * recebe o número como vem e, sem o DDI, não entrega.
 */
type Row = Record<string, unknown>;
const state = vi.hoisted(() => ({
  sb: null as null | ReturnType<typeof import("../setup/supabase-mock").makeSupabaseMock>,
  send: vi.fn(),
  rate: vi.fn(),
}));
vi.mock("@/integrations/supabase/client.server", () => ({
  get supabaseAdmin() {
    return state.sb;
  },
}));
vi.mock("@/lib/evolution.server", () => ({ sendTextForShop: state.send }));
vi.mock("@/lib/rate-limit.server", () => ({
  checkRateLimit: state.rate,
  getClientIp: () => "synthetic-loopback",
  tooManyRequests: () => new Response(null, { status: 429 }),
}));
vi.mock("@/lib/logger", () => ({ logger: { error: vi.fn(), info: vi.fn(), warn: vi.fn() } }));
import { Route as Reviews } from "@/routes/api/public/hooks/review-requests";

type Post = (context: { request: Request }) => Promise<Response>;
const review = (Reviews.options.server as { handlers: { POST: Post } }).handlers.POST;
const request = () => ({
  request: new Request("https://qa.example.invalid/job", {
    method: "POST",
    headers: { "x-cron-secret": "qa-synthetic-cron" },
  }),
});

function atendimento(phone: string | null): Row {
  return {
    id: "appointment-a",
    shop_id: "shop-a",
    client_id: "client-a",
    status: "completed",
    starts_at: new Date(Date.now() - 3 * 3600000).toISOString(),
    review_request_sent_at: null,
    shops: { name: "QA", slug: "qa" },
    clients: phone === null ? null : { name: "Sintético Teste", phone },
  };
}

async function rodar(phone: string | null) {
  state.sb = makeSupabaseMock(
    { appointments: [atendimento(phone)], idempotency_keys: [] },
    { gravar: true, unicas: { idempotency_keys: ["key"] } },
  );
  const resposta = await review(request());
  return { status: resposta.status, corpo: (await resposta.json()) as Record<string, number> };
}

beforeEach(() => {
  vi.stubEnv("CRON_SECRET", "qa-synthetic-cron");
  state.send.mockReset().mockResolvedValue({ sent: true });
  state.rate.mockReset().mockResolvedValue({ allowed: true });
});
afterEach(() => vi.unstubAllEnvs());

describe("pedido de avaliação: número entregue com o 55", () => {
  it.each([
    ["11987654321", "5511987654321"],
    ["(11) 98765-4321", "5511987654321"],
    [" 21 3333-4444 ", "552133334444"],
    ["+55 11 98765-4321", "5511987654321"],
    ["5511987654321", "5511987654321"],
    ["55991234567", "5555991234567"], // DDD 55 (RS) sem DDI
  ])("%j é entregue como %j", async (cadastro, entregue) => {
    const { status, corpo } = await rodar(cadastro);
    expect(status).toBe(200);
    expect(corpo.sent).toBe(1);
    expect(state.send).toHaveBeenCalledTimes(1);
    expect(state.send).toHaveBeenCalledWith("shop-a", entregue, expect.any(String), {
      retries: 0,
    });
  });

  it.each([null, "", "   ", "abc", "123", "9876-5432", "98765-4321"])(
    "%j é pulado sem entregar",
    async (cadastro) => {
      const { status, corpo } = await rodar(cadastro);
      expect(status).toBe(200);
      expect(corpo.skipped).toBe(1);
      expect(corpo.sent).toBe(0);
      expect(state.send).not.toHaveBeenCalled();
    },
  );
});
