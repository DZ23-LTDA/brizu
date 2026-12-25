import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { makeSupabaseMock } from "../setup/supabase-mock";

// O chat interno da Sofia numa loja de Manaus: o "hoje" que o modelo lê é o de lá, horário escrito no
// fuso de Brasília é recusado, e sem ler o relógio da loja a conversa não segue.
const estado = vi.hoisted(() => ({
  sb: null as null | ReturnType<typeof import("../setup/supabase-mock").makeSupabaseMock>,
  pedidos: [] as Array<{ system: string; tools: Record<string, unknown> }>,
}));

vi.mock("@/lib/sofia/sofia-telas-internas", () => ({ TELAS_INTERNAS_DA_SOFIA_LIBERADAS: true }));
vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => (opcoes: object) => ({ options: opcoes }),
}));
vi.mock("@supabase/supabase-js", () => ({
  createClient: () =>
    Object.assign(estado.sb!, {
      auth: { getUser: async () => ({ data: { user: { id: "u-1" } }, error: null }) },
    }),
}));
vi.mock("@/integrations/supabase/client.server", () => ({
  get supabaseAdmin() {
    return estado.sb;
  },
}));
vi.mock("@/lib/infra/rate-limit.server", async (original) => ({
  ...(await original<typeof import("@/lib/infra/rate-limit.server")>()),
  checkRateLimit: async () => ({ allowed: true }),
}));
vi.mock("@/lib/sofia/ai/ai-router.server", () => ({ getModelForTask: () => ({ model: {} }) }));
vi.mock("ai", async (original) => ({
  ...(await original<typeof import("ai")>()),
  streamText: (pedido: { system: string; tools: Record<string, unknown> }) => {
    estado.pedidos.push(pedido);
    return { toUIMessageStreamResponse: () => new Response("ok") };
  },
}));

type Rota = {
  options: { server: { handlers: { POST: (a: { request: Request }) => Promise<Response> } } };
};
let rota: Rota;
beforeAll(async () => {
  rota = ((await import("@/routes/api/sofia/chat")) as unknown as { Route: Rota }).Route;
}, 60_000);

let loja = 0;
function montar(timezone: string | null) {
  // loja nova a cada caso: o chat guarda o básico da loja por alguns instantes
  const id = `loja-${++loja}`;
  estado.sb = makeSupabaseMock(
    {
      shops: [{ id, name: "Studio X", timezone }],
      user_roles: [],
      shop_members: [{ user_id: "u-1", shop_id: id, role: "owner" }],
      clients: [],
    },
    {
      rpc: {
        my_professional_records: () => ({ data: [], error: null }),
        has_role: () => ({ data: false, error: null }),
        brizu_recurso_liberado: () => ({ data: true, error: null }),
      },
    },
  );
}
const conversar = () =>
  rota.options.server.handlers.POST({
    request: new Request("http://localhost/api/sofia/chat", {
      method: "POST",
      headers: { authorization: "Bearer x", "content-type": "application/json" },
      body: JSON.stringify({
        messages: [{ id: "1", role: "user", parts: [{ type: "text", text: "oi" }] }],
        context: "owner",
      }),
    }),
  });

beforeEach(() => {
  estado.pedidos.length = 0;
});

describe("chat interno da Sofia no relógio da loja", () => {
  it("o hoje do modelo é o de Manaus, e horário no fuso de Brasília é recusado", async () => {
    // 23:30 de 24/12 em Manaus; em Brasília já é 25/12
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-25T03:30:00Z") });
    try {
      montar("America/Manaus");
      expect((await conversar()).status).toBe(200);
      const { system, tools } = estado.pedidos[0]!;
      expect(system).toContain("Hoje é 2026-12-24 no fuso America/Manaus. Amanhã é 2026-12-25.");
      const chamar = (nome: string, pedido: object) =>
        (tools[nome] as { execute(a: unknown): Promise<unknown> }).execute(pedido);
      const starts_at = "2026-12-26T10:00:00-03:00";
      const recusa = { ok: false, error: "fuso_da_loja" };
      expect(
        await chamar("book_appointment", { professional_id: "p", service_id: "s", starts_at }),
      ).toMatchObject(recusa);
      expect(
        await chamar("reschedule_appointment", { appointment_id: "a", starts_at }),
      ).toMatchObject(recusa);
    } finally {
      vi.useRealTimers();
    }
  });

  it("sem ler o relógio da loja: pede para tentar de novo, sem chamar o modelo", async () => {
    montar(null);
    expect((await conversar()).status).toBe(503);
    expect(estado.pedidos).toHaveLength(0);
  });
});
