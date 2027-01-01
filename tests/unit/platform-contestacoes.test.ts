import { beforeEach, describe, expect, it, vi } from "vitest";
import { makeSupabaseMock } from "../setup/supabase-mock";

// Contestações na plataforma (20261124003396): só a leitura e quem pode pedir. O que a rotina devolve
// é provado executando-a em tests/sql/contestacao-perdida.sql.
const m = vi.hoisted(() => ({
  sb: null as null | ReturnType<typeof import("../setup/supabase-mock").makeSupabaseMock>,
  superAdmin: true,
  resposta: [] as unknown,
}));
vi.mock("@tanstack/react-start", () => ({
  createServerFn: () => {
    const b = { middleware: () => b, handler: (h: unknown) => h };
    return b;
  },
}));
vi.mock("@/integrations/supabase/auth-middleware", () => ({ requireSupabaseAuth: {} }));
vi.mock("@/lib/plataforma/platform-auth.server", () => ({
  assertSuperAdmin: async () => {
    if (!m.superAdmin) throw new Error("Forbidden: super_admin only");
  },
}));
vi.mock("@/integrations/supabase/client.server", () => ({
  get supabaseAdmin() {
    return m.sb;
  },
}));

import { platformListarContestacoes } from "@/lib/plataforma/platform-contestacoes.functions";

const listar = () =>
  (platformListarContestacoes as unknown as (a: unknown) => Promise<unknown>)({
    context: { userId: "admin-1", claims: {} },
  });

beforeEach(() => {
  m.superAdmin = true;
  m.resposta = [{ contestacao: "dp_1" }];
  m.sb = makeSupabaseMock({}, { rpc: { brizu_plataforma_contestacoes: () => m.resposta } });
});

describe("contestações na plataforma", () => {
  it("quem não é da plataforma é recusado antes de qualquer leitura", async () => {
    m.superAdmin = false;
    await expect(listar()).rejects.toThrow("Forbidden");
    expect(m.sb!.chamadasRpc).toEqual([]);
  });

  it("devolve o que a rotina devolve", async () => {
    expect(await listar()).toEqual([{ contestacao: "dp_1" }]);
  });

  it("leitura que falha é erro, nunca lista vazia", async () => {
    m.resposta = { data: null, error: { message: "caiu" } };
    await expect(listar()).rejects.toThrow("Não foi possível carregar as contestações.");
  });
});
