/**
 * Segurança de getMetaEmbeddedSignupConfig (a config pública do Cadastro
 * Incorporado da Meta que o navegador usa para montar o SDK).
 *
 * Prova a propriedade que o teste de varredura das portas do suporte
 * (portas-do-suporte.test.ts) só confere pelo corpo: a função confere
 * is_shop_manager pela SESSÃO da pessoa e recusa com o prefixo "forbidden"
 * ANTES de devolver qualquer coisa, e NUNCA devolve o valor do META_APP_SECRET
 * (só um booleano de presença). App ID e Config ID já são públicos no SDK.
 *
 * A server fn roda de verdade; só o gate (RPC da sessão) é simulado.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const LOJA = "3a674076-695b-4c1c-8350-96920ad25824";
// valor distintivo: nenhum campo da resposta pode conter isto
const SECRET = "secret-institucional-NUNCA-VOLTA-xyz";

vi.mock("@tanstack/react-start", () => ({
  createServerFn: () => {
    let validar: (d: unknown) => unknown = (d) => d;
    const b = {
      middleware: () => b,
      validator: (v: unknown) => {
        validar =
          typeof v === "function"
            ? (v as (d: unknown) => unknown)
            : (d) => (v as { parse: (d: unknown) => unknown }).parse(d);
        return b;
      },
      handler:
        (h: (a: { data: unknown; context: unknown }) => unknown) =>
        async (a: { data: unknown; context: unknown }) =>
          h({ data: validar(a.data), context: a.context }),
    };
    return b;
  },
}));
vi.mock("@/integrations/supabase/auth-middleware", () => ({
  requireSupabaseAuth: {},
  requireSupabaseAuthOuSuporte: {},
}));
vi.mock("@/lib/conta/confirmacao", () => ({ requireConfirmacao: {} }));

import { getMetaEmbeddedSignupConfig } from "@/lib/atendimento/embedded-signup.functions";

type Fn = (a: { data: unknown; context: unknown }) => Promise<unknown>;

/** context com a sessão da pessoa: o gate chama context.supabase.rpc, nunca a chave de serviço. */
function contexto(isManager: boolean | null, error: unknown = null) {
  const rpc = vi.fn(async () => ({ data: isManager, error }));
  return { userId: "pessoa-1", supabase: { rpc } };
}

const chamar = (context: unknown, data: unknown = { shopId: LOJA }) =>
  (getMetaEmbeddedSignupConfig as unknown as Fn)({ data, context });

beforeEach(() => {
  process.env.META_APP_ID = "app-123";
  process.env.META_CONFIG_ID = "cfg-456";
  process.env.META_APP_SECRET = SECRET;
  delete process.env.META_GRAPH_VERSION;
});
afterEach(() => {
  delete process.env.META_APP_ID;
  delete process.env.META_CONFIG_ID;
  delete process.env.META_APP_SECRET;
  delete process.env.META_GRAPH_VERSION;
});

describe("getMetaEmbeddedSignupConfig: gate pela sessão e nunca o secret", () => {
  it("não-manager: recusa com forbidden, sem devolver config", async () => {
    const ctx = contexto(false);
    await expect(chamar(ctx)).rejects.toThrow("forbidden");
    // confere pela SESSÃO da pessoa (não pela chave de serviço)
    expect(ctx.supabase.rpc).toHaveBeenCalledWith("is_shop_manager", {
      _shop_id: LOJA,
      _user_id: "pessoa-1",
    });
  });

  it("erro no RPC do gate: recusa com forbidden (falha fechado)", async () => {
    const ctx = contexto(null, { message: "rpc falhou" });
    await expect(chamar(ctx)).rejects.toThrow("forbidden");
  });

  it("manager: devolve só a config pública e NUNCA o valor do secret", async () => {
    const ctx = contexto(true);
    const r = (await chamar(ctx)) as Record<string, unknown>;
    expect(r).toEqual({
      configurado: true,
      appId: "app-123",
      configId: "cfg-456",
      graphVersion: "v21.0",
    });
    // o valor do secret não aparece em lugar nenhum da resposta
    expect(JSON.stringify(r)).not.toContain(SECRET);
    expect(Object.values(r)).not.toContain(SECRET);
    expect(r).not.toHaveProperty("appSecret");
  });

  it("sem META_APP_SECRET: configurado false, mas App ID/Config ID (públicos) ainda vêm", async () => {
    delete process.env.META_APP_SECRET;
    const r = (await chamar(contexto(true))) as Record<string, unknown>;
    expect(r).toMatchObject({ configurado: false, appId: "app-123", configId: "cfg-456" });
  });

  it("sem App ID: configurado false", async () => {
    delete process.env.META_APP_ID;
    const r = (await chamar(contexto(true))) as Record<string, unknown>;
    expect(r).toMatchObject({ configurado: false });
  });

  it("respeita META_GRAPH_VERSION quando definido", async () => {
    process.env.META_GRAPH_VERSION = "v22.0";
    const r = (await chamar(contexto(true))) as Record<string, unknown>;
    expect(r).toMatchObject({ graphVersion: "v22.0" });
  });
});
