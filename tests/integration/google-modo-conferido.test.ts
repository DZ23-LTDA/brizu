import { beforeEach, describe, expect, it, vi } from "vitest";
import { makeSupabaseMock, type OpcoesSupabaseMock } from "../setup/supabase-mock";

/* R64 V18: trocar o modo da agenda do Google só responde ok com a gravação conferida. */
const m = vi.hoisted(() => ({ banco: null as unknown }));

vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => (opcoes: unknown) => ({ options: opcoes }),
}));
vi.mock("@/lib/conta/auth-api.server", async (original) => ({
  ...(await original<typeof import("@/lib/conta/auth-api.server")>()),
  requireApiAuth: async () => ({ userId: "u1", claims: {}, supabase: m.banco, admin: m.banco }),
  assertPodeConectarGoogleDoProfissional: async () => undefined,
  withIdempotency: async (
    _ctx: unknown,
    _req: unknown,
    _escopo: string,
    run: () => Promise<{ status: number; body: unknown }>,
  ) => {
    const r = await run();
    return Response.json(r.body, { status: r.status });
  },
}));
vi.mock("@/integrations/supabase/client.server", () => ({
  get supabaseAdmin() {
    return m.banco;
  },
}));
vi.mock("@/lib/quest/google-calendar-api.server", () => ({
  getGoogleCalendarStatus: async () => ({ mode: "lido" }),
}));

const { Route } = await import("@/routes/api/professionals/$professionalId/google-calendar/mode");
const PRO = "11111111-1111-4111-8111-111111111111";

function trocar(mode: string): Promise<Response> {
  const rota = Route as unknown as {
    options: { server: { handlers: { PATCH: (a: unknown) => Promise<Response> } } };
  };
  return rota.options.server.handlers.PATCH({
    request: new Request("http://localhost/", { method: "PATCH", body: JSON.stringify({ mode }) }),
    params: { professionalId: PRO },
  });
}
const conexao = { id: "c1", professional_id: PRO, provider: "google", mode: "DZ23_ONLY" };
function banco(conexoes: Array<Record<string, unknown>>, opcoes: OpcoesSupabaseMock = {}) {
  m.banco = makeSupabaseMock(
    { professional_calendar_tokens: conexoes },
    { gravar: true, ...opcoes },
  );
}

describe("modo da agenda do Google", () => {
  beforeEach(() => banco([{ ...conexao }]));

  it("grava e responde ok", async () => {
    expect((await trocar("GOOGLE_SYNC")).status).toBe(200);
  });

  it("ATAQUE: o banco recusou — não responde ok", async () => {
    banco([{ ...conexao }], {
      erros: { "professional_calendar_tokens.update": { message: "caiu" } },
    });
    const r = await trocar("GOOGLE_SYNC");
    expect(r.status).toBe(503);
    expect(await r.json()).toMatchObject({ ok: false, error: { code: "MODE_NOT_SAVED" } });
  });

  it("ATAQUE: sem conta conectada nada é gravado — só o modo sem Google responde ok", async () => {
    banco([]);
    const r = await trocar("GOOGLE_PRIMARY_AVAILABILITY");
    expect(r.status).toBe(409);
    expect(await r.json()).toMatchObject({ ok: false, error: { code: "NOT_CONFIGURED" } });
    expect((await trocar("DZ23_ONLY")).status).toBe(200);
  });
});
