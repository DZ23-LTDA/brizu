import { beforeEach, expect, it, vi } from "vitest";

/* 20261124003515: sem o registro na auditoria o convite não é aceito. A tela só promete que nada mudou
 * quando o banco respondeu; se a resposta não chegou, a pessoa pode já ter entrado. */
const m = vi.hoisted(() => ({ error: null as unknown }));
vi.mock("@tanstack/react-start", () => ({
  createServerFn: () => {
    const b = {
      middleware: () => b,
      validator: () => b,
      handler: (h: unknown) => h,
    };
    return b;
  },
}));
vi.mock("@/integrations/supabase/auth-middleware", () => ({ requireSupabaseAuth: {} }));
vi.mock("@/integrations/supabase/client.server", () => ({
  supabaseAdmin: { rpc: async () => ({ data: null, error: m.error }) },
}));
const { aceitarConviteDeEquipe } = await import("@/lib/loja/convite-de-equipe.functions");
const aceitar = () =>
  (aceitarConviteDeEquipe as unknown as (a: unknown) => Promise<unknown>)({
    data: { token: "token-de-prova" },
    context: { userId: "ana" },
  });

beforeEach(() => {
  m.error = null;
});

it("o banco recusou: nada mudou, e pode tentar de novo", async () => {
  m.error = { code: "P0001", message: "x" };
  await expect(aceitar()).rejects.toThrow(
    "Não foi possível aceitar o convite. Nada mudou. Tente de novo.",
  );
});

it("a resposta não chegou: não diz que nada mudou", async () => {
  m.error = { code: "", message: "TypeError: fetch failed" };
  await expect(aceitar()).rejects.toThrow(/^Não foi possível aceitar o convite\.$/);
});
