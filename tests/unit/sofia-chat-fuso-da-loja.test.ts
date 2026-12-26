import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { makeSupabaseMock } from "../setup/supabase-mock";

// O chat interno da Sofia numa loja de Manaus: o "hoje" que o modelo lê é o de lá, horário escrito no
// fuso de Brasília é recusado, e sem ler o relógio da loja a conversa não segue.
const estado = vi.hoisted(() => ({
  sb: null as null | ReturnType<typeof import("../setup/supabase-mock").makeSupabaseMock>,
  /** a sessão de quem conversa, quando enxerga menos que o servidor */
  sessao: null as null | object,
  pedidos: [] as Array<{ system: string; tools: Record<string, unknown> }>,
}));

vi.mock("@/lib/sofia/sofia-telas-internas", () => ({ TELAS_INTERNAS_DA_SOFIA_LIBERADAS: true }));
vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => (opcoes: object) => ({ options: opcoes }),
}));
vi.mock("@supabase/supabase-js", () => ({
  createClient: () =>
    Object.assign(estado.sessao ?? estado.sb!, {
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
const conversar = (context = "owner", threadId?: string) =>
  rota.options.server.handlers.POST({
    request: new Request("http://localhost/api/sofia/chat", {
      method: "POST",
      headers: { authorization: "Bearer x", "content-type": "application/json" },
      body: JSON.stringify({
        messages: [{ id: "1", role: "user", parts: [{ type: "text", text: "oi" }] }],
        context,
        threadId,
      }),
    }),
  });

beforeEach(() => {
  estado.pedidos.length = 0;
  estado.sessao = null;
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

  it("cliente (que não lê shops pela sessão): a conversa segue no fuso da loja dele", async () => {
    montar("America/Manaus");
    const servidor = estado.sb!;
    servidor.tabelas.clients!.push({
      id: "ficha-1",
      shop_id: servidor.tabelas.shops![0]!.id,
      name: "Ana",
      auth_user_id: "u-1",
    });
    servidor.tabelas.shop_members!.length = 0;
    // a sessão do cliente: a RLS devolve shops vazia, sem erro
    estado.sessao = {
      ...servidor,
      from: (t: string) => (t === "shops" ? makeSupabaseMock({ shops: [] }) : servidor).from(t),
    };
    expect((await conversar("customer")).status).toBe(200);
    expect(estado.pedidos[0]!.system).toContain("no fuso America/Manaus");
  });

  it("falha de leitura da loja não fica guardada: a tentativa seguinte lê de novo", async () => {
    vi.stubEnv("SOFIA_TURN_CACHE", "true");
    try {
      montar("America/Manaus");
      const servidor = estado.sb!;
      const conversa = "33333333-3333-4333-8333-333333333333";
      const falha = makeSupabaseMock({}, { erros: { "shops.select": { message: "fora do ar" } } });
      estado.sb = {
        ...servidor,
        from: (t: string) => (t === "shops" ? falha : servidor).from(t),
      };
      const caiu = await conversar("owner", conversa);
      expect([caiu.status, await caiu.text()]).toEqual([503, "Shop check unavailable"]);
      estado.sb = servidor;
      expect(await (await conversar("owner", conversa)).text()).not.toBe("Shop check unavailable");
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("sem ler o relógio da loja: pede para tentar de novo, sem chamar o modelo", async () => {
    montar(null);
    expect((await conversar()).status).toBe(503);
    expect(estado.pedidos).toHaveLength(0);
  });
});
