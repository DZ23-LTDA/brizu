/**
 * Operações da Evolution por COMPORTAMENTO (correção 11): status para a equipe,
 * mutações só para o dono, desconexão (tela e HTTP) pela mesma operação
 * cercada da central, e reset da plataforma sem aceitar status do navegador.
 * Substitui as asserções de texto de tests/unit/whatsapp-human-operations.test.ts
 * sobre evolution.functions.ts, a rota de desconexão e platform-ops.functions.ts.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { makeSupabaseMock } from "../setup/supabase-mock";

const estado = vi.hoisted(() => ({
  sb: null as null | ReturnType<typeof import("../setup/supabase-mock").makeSupabaseMock>,
  membro: true,
  gestao: true,
  dono: true,
  vivo: vi.fn(),
  desconectar: vi.fn(),
  logoutInstance: vi.fn(),
  auditoria: vi.fn(),
  superAdmin: vi.fn(),
  chaves: null as null | ReturnType<typeof import("../setup/supabase-mock").makeSupabaseMock>,
  // sessão real (requireApiAuth): token -> usuário; posse real (assertShopOwner): usuário -> lojas
  tokens: {} as Record<string, string>,
  posse: {} as Record<string, string[]>,
}));

vi.mock("@/lib/conta/confirmacao", () => ({ requireConfirmacao: {} }));
vi.mock("@tanstack/react-start", () => ({
  createServerFn: () => {
    let validar: (d: unknown) => unknown = (d) => d;
    let middlewares: unknown[] = [];
    const b = {
      middleware: (m: unknown[]) => {
        middlewares = m;
        return b;
      },
      validator: (v: unknown) => {
        validar =
          typeof v === "function"
            ? (v as (d: unknown) => unknown)
            : (d) => (v as { parse: (d: unknown) => unknown }).parse(d);
        return b;
      },
      handler: (h: (a: { data: unknown; context: unknown }) => unknown) =>
        Object.assign(
          async (a: { data: unknown; context: unknown }) =>
            h({ data: validar(a.data), context: a.context }),
          { middlewares },
        ),
    };
    return b;
  },
}));
vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => (options: unknown) => ({ options }),
}));
vi.mock("@/integrations/supabase/auth-middleware", () => ({ requireSupabaseAuth: {} }));
vi.mock("@/integrations/supabase/client.server", () => ({
  get supabaseAdmin() {
    return estado.sb;
  },
}));
vi.mock("@/lib/atendimento/whatsapp.server", () => ({
  getEvolutionStatus: (...a: unknown[]) => estado.vivo(...a),
  disconnectEvolution: (...a: unknown[]) => estado.desconectar(...a),
}));
vi.mock("@/lib/atendimento/evolution.server", () => ({
  logoutInstance: (...a: unknown[]) => estado.logoutInstance(...a),
}));
vi.mock("@/lib/plataforma/platform-audit.server", () => ({
  logPlatformAudit: (...a: unknown[]) => estado.auditoria(...a),
}));
vi.mock("@/lib/plataforma/platform-auth.server", () => ({
  assertSuperAdmin: (...a: unknown[]) => estado.superAdmin(...a),
}));
// auth-api.server.ts é o REAL inteiro (requireApiAuth, assertShopOwner,
// withApiError, withIdempotency). Só a borda externa é simulada: o cliente do
// Supabase que requireApiAuth cria — getClaims resolve o token conhecido e a
// RPC is_shop_primary_owner responde pela posse da fixture.
vi.mock("@supabase/supabase-js", async (importOriginal) => {
  const real = await importOriginal<typeof import("@supabase/supabase-js")>();
  const { makeSupabaseMock } = await import("../setup/supabase-mock");
  return {
    ...real,
    createClient: () => ({
      auth: {
        getClaims: async (token: string) =>
          estado.tokens[token]
            ? { data: { claims: { sub: estado.tokens[token] } }, error: null }
            : { data: null, error: { message: "invalid JWT" } },
      },
      rpc: makeSupabaseMock(
        {},
        {
          rpc: {
            is_shop_primary_owner: (a) => {
              const { _shop_id, _user_id } = a as { _shop_id: string; _user_id: string };
              return (estado.posse[_user_id] ?? []).includes(_shop_id);
            },
          },
        },
      ).rpc,
    }),
  };
});

import * as evolucao from "@/lib/atendimento/evolution.functions";
import {
  evolutionLogout,
  evolutionStatus,
  evolutionSyncHistory,
} from "@/lib/atendimento/evolution.functions";
import { platformWhatsAppResetStatus } from "@/lib/plataforma/platform-ops.functions";

const LOJA = "3a674076-695b-4c1c-8350-96920ad25824";
const LOJA_B = "9b1f0c2e-4d5a-4b6c-8d7e-0f1a2b3c4d5e";
type Fn = (a: { data: unknown; context: unknown }) => Promise<Record<string, unknown>>;
const chamar = (fn: unknown, data: unknown, userId = "user-1") =>
  (fn as Fn)({ data, context: { userId, supabase: {} } });

beforeEach(() => {
  estado.membro = true;
  estado.gestao = true;
  estado.dono = true;
  estado.vivo
    .mockReset()
    .mockResolvedValue({ state: "CONNECTED", instanceName: "dz23_3a674076695b4c1c83509692" });
  estado.desconectar.mockReset().mockResolvedValue({ state: "DISCONNECTED" });
  estado.logoutInstance.mockReset();
  estado.auditoria.mockReset();
  estado.superAdmin.mockReset().mockResolvedValue(undefined);
  estado.chaves = makeSupabaseMock(
    { idempotency_keys: [] },
    { gravar: true, unicas: { idempotency_keys: ["key"] } },
  );
  estado.tokens = { "h.p.token-dono-a": "dono-a", "h.p.token-dono-b": "dono-b" };
  estado.posse = { "dono-a": [LOJA], "dono-b": [LOJA_B] };
  estado.sb = makeSupabaseMock(
    { shops: [{ id: LOJA, whatsapp_instance_name: "dz23_3a674076695b4c1c83509692" }] },
    {
      rpc: {
        is_shop_member: () => estado.membro,
        is_shop_manager: () => estado.gestao,
        is_shop_primary_owner: () => estado.dono,
      },
    },
  );
});

describe("status da Evolution: a gestão da loja pode ver", () => {
  it("gerente (gestão, não dono) lê o status vivo", async () => {
    estado.dono = false;
    expect(await chamar(evolutionStatus, { shopId: LOJA })).toEqual({
      ok: true,
      status: { state: "CONNECTED", instanceName: "dz23_3a674076695b4c1c83509692" },
    });
    expect(estado.sb!.chamadasRpc.map((c) => c.nome)).toEqual(["is_shop_manager"]);
  });

  it("membro fora da gestão (recepção) não vê", async () => {
    estado.dono = false;
    estado.gestao = false;
    expect(await chamar(evolutionStatus, { shopId: LOJA })).toEqual({
      ok: false,
      error: "forbidden",
    });
    expect(estado.vivo).not.toHaveBeenCalled();
  });

  it("quem não é da loja não vê", async () => {
    estado.membro = false;
    estado.gestao = false;
    expect(await chamar(evolutionStatus, { shopId: LOJA })).toEqual({
      ok: false,
      error: "forbidden",
    });
    expect(estado.vivo).not.toHaveBeenCalled();
  });
});

describe("desconectar: só o dono, pela operação cercada da central", () => {
  it("o dono desconecta pela central (com o usuário), nunca pelo logout cru", async () => {
    const r = await chamar(evolutionLogout, { shopId: LOJA }, "dono-1");
    expect(r).toEqual({ ok: true, status: { state: "DISCONNECTED" } });
    expect(estado.desconectar).toHaveBeenCalledWith(LOJA, "dono-1");
    expect(estado.logoutInstance).not.toHaveBeenCalled();
    expect(estado.sb!.chamadasRpc.map((c) => c.nome)).toEqual(["is_shop_primary_owner"]);
  });

  it("equipe que não é dona não desconecta", async () => {
    estado.dono = false;
    expect(await chamar(evolutionLogout, { shopId: LOJA })).toEqual({
      ok: false,
      error: "forbidden",
    });
    expect(estado.desconectar).not.toHaveBeenCalled();
  });

  it("loja sem instância vinculada: no_instance (o navegador não escolhe instância)", async () => {
    estado.sb!.tabelas.shops = [{ id: LOJA, whatsapp_instance_name: null }];
    await expect(chamar(evolutionLogout, { shopId: LOJA, instance: "outra" })).rejects.toThrow(
      /unrecognized/i,
    );
    expect(await chamar(evolutionLogout, { shopId: LOJA })).toEqual({
      ok: false,
      error: "no_instance",
    });
  });
});

describe("importar histórico: só o dono, com a instância gravada", () => {
  it("equipe que não é dona não importa", async () => {
    estado.dono = false;
    expect(await chamar(evolutionSyncHistory, { shopId: LOJA })).toEqual({
      ok: false,
      error: "Sem acesso a este estabelecimento.",
    });
    expect(estado.sb!.chamadasRpc.map((c) => c.nome)).toEqual(["is_shop_primary_owner"]);
  });

  it("loja sem instância vinculada não importa", async () => {
    estado.sb!.tabelas.shops = [{ id: LOJA, whatsapp_instance_name: "  " }];
    expect(await chamar(evolutionSyncHistory, { shopId: LOJA })).toMatchObject({ ok: false });
  });

  it("o navegador não escolhe a instância (campo extra é recusado)", async () => {
    await expect(
      chamar(evolutionSyncHistory, { shopId: LOJA, instance: "instancia-alheia" }),
    ).rejects.toThrow(/unrecognized/i);
  });
});

describe("status do WhatsApp nunca vem do navegador", () => {
  it("não existe mais a função que gravava o status mandado pelo navegador", () => {
    expect(evolucao).not.toHaveProperty("evolutionSyncShop");
  });
});

describe("rota HTTP de desconexão (sessão, posse e idempotência reais)", () => {
  beforeEach(() => {
    vi.stubEnv("SUPABASE_URL", "https://supabase.test");
    vi.stubEnv("SUPABASE_PUBLISHABLE_KEY", "chave-publica-de-teste");
    // supabaseAdmin (ctx.admin) = banco estrito com a tabela de idempotência
    estado.sb = estado.chaves;
  });
  afterEach(() => vi.unstubAllEnvs());

  let pedido = 0;
  async function postar(o: { loja?: string; token?: string | null; chave?: string | null } = {}) {
    const loja = o.loja ?? LOJA;
    const token = o.token === undefined ? "h.p.token-dono-a" : o.token;
    const chave = o.chave === undefined ? `pedido-${++pedido}` : o.chave;
    const { Route } = await import("@/routes/api/shops/$shopId/whatsapp/evolution/disconnect");
    const POST = (
      Route as unknown as {
        options: {
          server: {
            handlers: {
              POST: (a: { request: Request; params: { shopId: string } }) => Promise<Response>;
            };
          };
        };
      }
    ).options.server.handlers.POST;
    const headers: Record<string, string> = {};
    if (token) headers.authorization = `Bearer ${token}`;
    if (chave) headers["idempotency-key"] = chave;
    return POST({
      request: new Request(`https://brizu.test/api/shops/${loja}/whatsapp/evolution/disconnect`, {
        method: "POST",
        headers,
      }),
      params: { shopId: loja },
    });
  }

  it("o dono desconecta a própria loja pela mesma operação da tela", async () => {
    const r = await postar();
    expect(r.status).toBe(200);
    expect(estado.desconectar).toHaveBeenCalledWith(LOJA, "dono-a");
  });

  it("sem sessão ou com token inválido: 401 e nada desconectado", async () => {
    const semSessao = await postar({ token: null });
    expect(semSessao.status).toBe(401);
    expect(await semSessao.json()).toMatchObject({ error: { code: "UNAUTHORIZED" } });
    expect((await postar({ token: "h.p.forjado" })).status).toBe(401);
    expect(estado.desconectar).not.toHaveBeenCalled();
  });

  it("dono da loja A não desconecta a loja B: 403 e nada desconectado", async () => {
    const r = await postar({ loja: LOJA_B, token: "h.p.token-dono-a" });
    expect(r.status).toBe(403);
    expect(await r.json()).toMatchObject({ error: { code: "FORBIDDEN" } });
    expect(estado.desconectar).not.toHaveBeenCalled();
  });

  it("operação em andamento ou superada: 409", async () => {
    for (const erro of [
      "EVOLUTION_OPERATION_IN_PROGRESS:connect",
      "EVOLUTION_OPERATION_SUPERSEDED",
    ]) {
      estado.desconectar.mockRejectedValueOnce(new Error(erro));
      const r = await postar();
      expect(r.status, erro).toBe(409);
      expect(await r.json()).toMatchObject({ error: { code: "OPERATION_IN_PROGRESS" } });
    }
  });

  // Antes era `it.fails` (o 409 de "operação em andamento" ficava gravado e a
  // repetição com a MESMA chave ficava presa em 409); a rota o marca
  // `transitoria` e o withIdempotency solta a reserva.
  it("depois de um 409 transitório, repetir a mesma chave desconecta", async () => {
    estado.desconectar.mockRejectedValueOnce(new Error("EVOLUTION_OPERATION_IN_PROGRESS:connect"));
    expect((await postar({ chave: "tenta-de-novo" })).status).toBe(409);
    // a operação concorrente terminou: o retry com a mesma chave deve executar
    const retry = await postar({ chave: "tenta-de-novo" });
    expect(retry.status).toBe(200);
    expect(estado.desconectar).toHaveBeenCalledTimes(2);
  });

  it("erro inesperado vira 500 genérico (sem vazar a mensagem)", async () => {
    estado.desconectar.mockRejectedValueOnce(new Error("detalhe-interno-privado"));
    const r = await postar();
    expect(r.status).toBe(500);
    expect(await r.text()).not.toContain("detalhe-interno-privado");
  });

  it("idempotência: sem chave, 400 e nada desconectado", async () => {
    const r = await postar({ chave: null });
    expect(r.status).toBe(400);
    expect(await r.json()).toMatchObject({ error: { code: "INVALID_REQUEST" } });
    expect(estado.desconectar).not.toHaveBeenCalled();
  });

  it("idempotência: repetir a mesma chave devolve a resposta gravada sem desconectar de novo", async () => {
    const primeira = await postar({ chave: "repete-1" });
    expect(primeira.status).toBe(200);
    const corpo = await primeira.json();
    estado.desconectar.mockResolvedValue({ state: "OUTRO" });
    const repetida = await postar({ chave: "repete-1" });
    expect(repetida.status).toBe(200);
    expect(await repetida.json()).toEqual(corpo);
    expect(estado.desconectar).toHaveBeenCalledTimes(1);
    expect(estado.chaves!.tabelas.idempotency_keys).toEqual([
      expect.objectContaining({
        key: `wa:evo:disconnect:${LOJA}:dono-a:repete-1`,
        response_status: 200,
      }),
    ]);
  });

  it("idempotência entre lojas: a mesma chave em outra loja executa de novo (sem replay cruzado)", async () => {
    await postar({ loja: LOJA, token: "h.p.token-dono-a", chave: "mesma" });
    estado.desconectar.mockResolvedValue({ state: "DESCONECTADA_B" });
    const b = await postar({ loja: LOJA_B, token: "h.p.token-dono-b", chave: "mesma" });
    expect(await b.json()).toMatchObject({ data: { state: "DESCONECTADA_B" } });
    expect(estado.desconectar.mock.calls).toEqual([
      [LOJA, "dono-a"],
      [LOJA_B, "dono-b"],
    ]);
    expect((estado.chaves!.tabelas.idempotency_keys ?? []).map((l) => l.key).sort()).toEqual(
      [`wa:evo:disconnect:${LOJA}:dono-a:mesma`, `wa:evo:disconnect:${LOJA_B}:dono-b:mesma`].sort(),
    );
  });

  it("idempotência: chave nova executa de novo", async () => {
    await postar({ chave: "a-1" });
    await postar({ chave: "a-2" });
    expect(estado.desconectar).toHaveBeenCalledTimes(2);
  });

  it("sem instância: 400", async () => {
    estado.desconectar.mockRejectedValueOnce(new Error("NO_INSTANCE"));
    expect((await postar()).status).toBe(400);
  });
});

describe("reset de status pela plataforma", () => {
  it("o status vem do provedor vivo; o navegador não manda status", async () => {
    const r = await chamar(platformWhatsAppResetStatus, { shop_id: LOJA });
    expect(r).toMatchObject({ ok: true, status: { state: "CONNECTED" } });
    expect(estado.vivo).toHaveBeenCalledWith(LOJA);
    expect(estado.auditoria).toHaveBeenCalledWith(
      expect.objectContaining({ action: "whatsapp.reset_status", target_shop_id: LOJA }),
    );
    await expect(
      chamar(platformWhatsAppResetStatus, { shop_id: LOJA, status: "connected" }),
    ).rejects.toThrow(/unrecognized/i);
  });

  it("provedor em erro: não reconcilia nada", async () => {
    estado.vivo.mockResolvedValue({ state: "ERROR", errorMessage: "fora do ar" });
    await expect(chamar(platformWhatsAppResetStatus, { shop_id: LOJA })).rejects.toThrow(
      "fora do ar",
    );
    expect(estado.auditoria).not.toHaveBeenCalled();
  });

  it("só superadmin", async () => {
    estado.superAdmin.mockRejectedValue(new Error("forbidden"));
    await expect(chamar(platformWhatsAppResetStatus, { shop_id: LOJA })).rejects.toThrow(
      "forbidden",
    );
    expect(estado.vivo).not.toHaveBeenCalled();
  });
});

describe("autenticação exigida", () => {
  it("toda server function registra o middleware de sessão (o userId não vem do navegador)", async () => {
    const { requireSupabaseAuth } = await import("@/integrations/supabase/auth-middleware");
    for (const [nome, fn] of Object.entries({
      evolutionStatus,
      evolutionLogout,
      evolutionSyncHistory,
      platformWhatsAppResetStatus,
    })) {
      expect((fn as unknown as { middlewares: unknown[] }).middlewares, nome).toContain(
        requireSupabaseAuth,
      );
    }
  });
});
