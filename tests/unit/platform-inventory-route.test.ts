import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { makeSupabaseMock } from "../setup/supabase-mock";

/*
 * Mock único do Supabase em modo estrito (correção 11): o inventário vem de um
 * RPC com handler; sem tabelas declaradas, qualquer leitura direta de tabela
 * falharia — a rota só pode usar a projeção restrita.
 */
type Context = { request: Request };
const state = vi.hoisted(() => ({
  get: async (_context: Context): Promise<Response> => {
    throw new Error("Route not registered");
  },
  sb: null as null | ReturnType<typeof import("../setup/supabase-mock").makeSupabaseMock>,
  linhas: [] as unknown,
  erro: null as null | { message: string; code?: string },
}));

vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => (options: { server: { handlers: { GET: typeof state.get } } }) => {
    state.get = options.server.handlers.GET;
    return options;
  },
}));
vi.mock("@/integrations/supabase/client.server", () => ({
  get supabaseAdmin() {
    return state.sb;
  },
}));

await import("@/routes/api/internal/platform/inventory");

function request(token?: string): Request {
  return new Request("https://barber.test/api/internal/platform/inventory", {
    headers: token ? { authorization: `Bearer ${token}` } : {},
  });
}

const LOJA = {
  id: "shop-1",
  name: "Barbearia QA",
  vertical: "barbearia",
  status: "active",
  services: 2,
  professionals: 1,
};

describe("Barber platform inventory route", () => {
  const token = "platform-inventory-test-token-longer-than-32-characters";

  beforeEach(() => {
    vi.stubEnv("DZ23_PLATFORM_INVENTORY_TOKEN", token);
    state.linhas = [LOJA];
    state.erro = null;
    state.sb = makeSupabaseMock(
      {},
      {
        gravar: true,
        rpc: {
          dz23_platform_inventory: () =>
            state.erro ? { data: null, error: state.erro } : { data: state.linhas, error: null },
        },
      },
    );
  });

  afterEach(() => vi.unstubAllEnvs());

  it.each([undefined, "wrong-service-token", `${token}x`])(
    "rejects absent or invalid service bearer before querying Supabase: %s",
    async (supplied) => {
      expect((await state.get({ request: request(supplied) })).status).toBe(401);
      expect(state.sb!.chamadasRpc).toEqual([]);
    },
  );

  it.each(["", "   "])(
    "sem token configurado no servidor (%j), recusa até o cabeçalho 'Bearer ' vazio",
    async (configurado) => {
      vi.stubEnv("DZ23_PLATFORM_INVENTORY_TOKEN", configurado);
      for (const authorization of ["Bearer ", "Bearer    ", undefined]) {
        const r = new Request("https://barber.test/api/internal/platform/inventory", {
          headers: authorization === undefined ? {} : { authorization },
        });
        expect((await state.get({ request: r })).status).toBe(401);
      }
      expect(state.sb!.chamadasRpc).toEqual([]);
    },
  );

  it("returns only the constrained inventory projection to the authorized Core service", async () => {
    // linha com colunas a mais: a rota devolve só a projeção do contrato
    state.linhas = [{ ...LOJA, phone: "+5511999999999", owner_id: "dono-secreto" }];
    const response = await state.get({ request: request(token) });
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(state.sb!.chamadasRpc).toEqual([{ nome: "dz23_platform_inventory", args: undefined }]);
    expect(state.sb!.chamadas).toEqual([]);
    expect(body).toEqual({ contractVersion: "2026-11-22", product: "barber", shops: [LOJA] });
    expect(JSON.stringify(body)).not.toContain("phone");
    expect(JSON.stringify(body)).not.toContain("owner_id");
  });

  it("erro do RPC: 503 sem vazar o detalhe", async () => {
    state.erro = { message: "permission denied for function", code: "42501" };
    const response = await state.get({ request: request(token) });
    expect(response.status).toBe(503);
    expect(await response.text()).not.toContain("permission denied");
  });

  it.each([
    { id: "shop-1", name: "missing fields" },
    { ...LOJA, services: undefined },
    { ...LOJA, vertical: "salao" },
    { ...LOJA, services: -1 },
    { ...LOJA, professionals: 1.5 },
    { ...LOJA, name: "   " },
  ])(
    "fails closed instead of fabricating an inventory row from invalid RPC data",
    async (invalidRow) => {
      state.linhas = [LOJA, invalidRow];

      expect((await state.get({ request: request(token) })).status).toBe(503);
    },
  );

  it("resposta que não é lista também falha fechado", async () => {
    state.linhas = { shops: [LOJA] };
    expect((await state.get({ request: request(token) })).status).toBe(503);
  });
});
