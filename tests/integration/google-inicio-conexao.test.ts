import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/*
 * Todo início de conexão com o Google registra a tentativa (correção 11:
 * comportamento, não texto). Os dois pontos que abrem o OAuth com login rodam
 * de verdade:
 *   - a rota POST /api/professionals/:id/google-calendar/connect;
 *   - a server function getGoogleAuthUrl (src/lib/google/google-calendar.functions.ts).
 * (O convite sem login está em google-convite-rota.test.ts.) Os dois chamam
 * iniciarOAuthGoogle, que registra a tentativa, e NUNCA assinam um state solto
 * com signOAuthState.
 */
const g = vi.hoisted(() => ({
  iniciar: vi.fn(),
  assinarSolto: vi.fn(() => {
    throw new Error("state solto: signOAuthState não pode ser chamado aqui");
  }),
  cookie: vi.fn(),
  autenticar: vi.fn(),
  autorizar: vi.fn(),
  acesso: "FULL",
}));

vi.mock("@tanstack/react-start/server", () => ({ setCookie: g.cookie }));
// A URL de consentimento (escopos), o nome e as opções do cookie e a leitura da
// configuração são os REAIS; só o registro da tentativa (banco) é simulado, e
// assinar um state solto é proibido.
vi.mock("@/lib/quest/google-calendar-api.server", async (original) => ({
  ...(await original<typeof import("@/lib/quest/google-calendar-api.server")>()),
  iniciarOAuthGoogle: g.iniciar,
  signOAuthState: g.assinarSolto,
}));
// rota connect: o wrapper de erro e as respostas HTTP são os REAIS; só a
// validação do token e a consulta de permissão são simuladas (respondem com os
// erros reais unauthorized()/forbidden())
vi.mock("@/integrations/supabase/client.server", () => ({
  supabaseAdmin: { rpc: async () => ({ data: [{ access: g.acesso }], error: null }) },
}));
vi.mock("@/lib/conta/auth-api.server", async (original) => ({
  ...(await original<typeof import("@/lib/conta/auth-api.server")>()),
  requireApiAuth: g.autenticar,
  assertPodeConectarGoogleDoProfissional: g.autorizar,
}));
// server function: createServerFn simulado como nos outros testes de comportamento
vi.mock("@tanstack/react-start", () => ({
  createServerFn: () => {
    let validar: (d: unknown) => unknown = (d) => d;
    const b = {
      middleware: () => b,
      validator: (v: (d: unknown) => unknown) => {
        validar = v;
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
vi.mock("@/integrations/supabase/auth-middleware", () => ({ requireSupabaseAuth: {} }));

import { Route as Connect } from "@/routes/api/professionals/$professionalId/google-calendar/connect";
import { getGoogleAuthUrl } from "@/lib/google/google-calendar.functions";
import { AVISO_CONTA_SO_LEITURA } from "@/lib/comum/mensagem-de-erro";
import { forbidden, unauthorized } from "@/lib/conta/auth-api.server";
import { nomeCookieOAuth, oauthStateCookieOptions } from "@/lib/quest/google-calendar-api.server";

const PRO = "11111111-1111-4111-8111-111111111111";
const NONCE = "0123456789abcdef".repeat(3);
const STATE = `pro.${PRO}.1733100000.${NONCE}.assinatura-sintetica`;
const CONTATOS = "https://www.googleapis.com/auth/contacts";
const AGENDA = "https://www.googleapis.com/auth/calendar.events";

/** a URL de consentimento pede Agenda E Contatos, com o state desta tentativa */
function conferirConsentimento(url: string) {
  const u = new URL(url);
  expect(u.origin).toBe("https://accounts.google.com");
  const escopos = (u.searchParams.get("scope") ?? "").split(" ");
  expect(escopos).toContain(CONTATOS);
  expect(escopos).toContain(AGENDA);
  expect(u.searchParams.get("state")).toBe(STATE);
  expect(u.searchParams.get("access_type")).toBe("offline");
}

/** o cookie do nonce: nome por fluxo, só o nonce, httpOnly, lax e na raiz */
function conferirCookie() {
  expect(g.cookie).toHaveBeenCalledWith(nomeCookieOAuth(STATE), NONCE, oauthStateCookieOptions());
  expect(nomeCookieOAuth(STATE)).not.toBe(nomeCookieOAuth(null));
  expect(oauthStateCookieOptions()).toMatchObject({ httpOnly: true, sameSite: "lax", path: "/" });
}
type Post = (a: { request: Request; params: Record<string, string> }) => Promise<Response>;
const post = (Connect.options.server as { handlers: { POST: Post } }).handlers.POST;

/**
 * supabase do contexto (a RLS decide o que o usuário enxerga): por padrão o
 * profissional é do próprio usuário; cada caso pode trocar o que a consulta
 * devolve, se o usuário é membro (is_shop_member), se é dono/admin da loja
 * (is_shop_owner, a regra de quem conecta) e se é da gerência (is_shop_manager,
 * que inclui o gerente e NÃO basta).
 */
const visao = vi.hoisted(() => ({
  profissional: null as null | { id: string; shop_id: string; user_id: string },
  membro: true,
  dona: false,
  gerente: false,
  rpcs: [] as Array<{ nome: string; args: unknown }>,
}));
const contexto = {
  userId: "u1",
  supabase: {
    from: () => {
      const q = {
        select: () => q,
        eq: () => q,
        maybeSingle: async () => ({ data: visao.profissional }),
      };
      return q;
    },
    rpc: async (nome: string, args: unknown) => {
      visao.rpcs.push({ nome, args });
      if (nome === "is_shop_owner") return { data: visao.dona };
      if (nome === "is_shop_manager") return { data: visao.dona || visao.gerente };
      if (nome === "is_shop_member") return { data: visao.membro };
      return { data: null };
    },
  },
};

beforeEach(() => {
  visao.profissional = { id: PRO, shop_id: "loja-1", user_id: "u1" };
  visao.membro = true;
  visao.dona = false;
  visao.gerente = false;
  visao.rpcs = [];
  g.autenticar.mockReset().mockResolvedValue({ userId: "u1" });
  g.autorizar.mockReset().mockResolvedValue({ id: PRO, shop_id: "loja-1", user_id: "u1" });
  g.acesso = "FULL";
  g.iniciar.mockReset().mockResolvedValue(STATE);
  g.assinarSolto.mockClear();
  g.cookie.mockReset();
  vi.stubEnv("GOOGLE_CLIENT_ID", "id-sintetico");
  vi.stubEnv("GOOGLE_CLIENT_SECRET", "segredo-sintetico");
  vi.stubEnv("GOOGLE_REDIRECT_URI", "");
});
afterEach(() => vi.unstubAllEnvs());

describe("rota connect", () => {
  it("plano vencido: 403 com o que fazer, sem registrar tentativa nem cookie", async () => {
    g.acesso = "RESTRICTED";
    const r = await chamar();
    expect(r.status).toBe(403);
    expect(await r.json()).toMatchObject({
      error: { code: "PLANO_VENCIDO", message: AVISO_CONTA_SO_LEITURA },
    });
    expect(g.iniciar).not.toHaveBeenCalled();
    expect(g.cookie).not.toHaveBeenCalled();
  });

  const chamar = (corpo: Record<string, unknown> = {}) =>
    post({
      request: new Request(
        `https://brizu.example.invalid/api/professionals/${PRO}/google-calendar/connect`,
        {
          method: "POST",
          body: JSON.stringify(corpo),
        },
      ),
      params: { professionalId: PRO },
    });

  it.each([
    [{}, "pro"],
    [{ origem: "perfil" }, "pro"],
    [{ origem: "assistente" }, "wiz"],
  ])(
    "%j: registra a tentativa (%s), grava o cookie do nonce e não assina state solto",
    async (corpo, tipo) => {
      const r = await chamar(corpo);
      expect(r.status).toBe(200);
      // a tentativa leva quem iniciou (vai assinado no state)
      expect(g.iniciar).toHaveBeenCalledWith(tipo, PRO, "u1");
      conferirCookie();
      const url = JSON.stringify(await r.json()).match(/https:\/\/accounts\.google\.com[^"]+/);
      expect(url, "a resposta deve trazer a URL de consentimento").not.toBeNull();
      conferirConsentimento(url![0]);
      expect(g.assinarSolto).not.toHaveBeenCalled();
    },
  );

  it("confere a autorização sobre ESTE profissional antes de abrir a tentativa", async () => {
    await chamar();
    expect(g.autorizar).toHaveBeenCalledWith({ userId: "u1" }, PRO);
    expect(g.autorizar.mock.invocationCallOrder[0]).toBeLessThan(
      g.iniciar.mock.invocationCallOrder[0]!,
    );
  });

  it.each([
    ["sem sessão", () => g.autenticar.mockRejectedValue(unauthorized()), 401, "UNAUTHORIZED"],
    [
      "profissional de outra loja",
      () => g.autorizar.mockRejectedValue(forbidden()),
      403,
      "FORBIDDEN",
    ],
    [
      "erro inesperado na autorização",
      () => g.autorizar.mockRejectedValue(new Error("banco fora")),
      500,
      "ERROR",
    ],
  ] as const)(
    "%s: responde %i (%s) sem abrir tentativa nem gravar cookie",
    async (_n, preparar, status, codigo) => {
      preparar();
      const r = await chamar();
      expect(r.status).toBe(status);
      expect(await r.json()).toMatchObject({ ok: false, error: { code: codigo } });
      expect(g.iniciar).not.toHaveBeenCalled();
      expect(g.cookie).not.toHaveBeenCalled();
    },
  );

  it("Google não configurado: 503 sem abrir tentativa", async () => {
    for (const nome of [
      "GOOGLE_CLIENT_ID",
      "GOOGLE_OAUTH_CLIENT_ID",
      "GOOGLE_CLIENT_SECRET",
      "GOOGLE_OAUTH_CLIENT_SECRET",
    ])
      vi.stubEnv(nome, "");
    const r = await chamar();
    expect(r.status).toBe(503);
    expect(g.iniciar).not.toHaveBeenCalled();
  });
});

describe("server function getGoogleAuthUrl", () => {
  const chamar = (origem = "https://brizu.com.br") =>
    (
      getGoogleAuthUrl as unknown as (a: {
        data: unknown;
        context: unknown;
      }) => Promise<{ url: string }>
    )({
      data: { professionalId: PRO, origin: origem },
      context: contexto,
    });

  it("registra a tentativa, grava o cookie e não assina state solto", async () => {
    const r = await chamar();
    conferirConsentimento(r.url);
    expect(g.iniciar).toHaveBeenCalledWith("pro", PRO, "u1");
    conferirCookie();
    expect(g.assinarSolto).not.toHaveBeenCalled();
  });

  it("profissional que o usuário não enxerga (outra loja, RLS): forbidden, sem tentativa", async () => {
    visao.profissional = null;
    await expect(chamar()).rejects.toThrow("forbidden");
    expect(g.iniciar).not.toHaveBeenCalled();
    expect(g.cookie).not.toHaveBeenCalled();
  });

  it("profissional de outra pessoa numa loja em que o usuário não é membro: forbidden", async () => {
    visao.profissional = { id: PRO, shop_id: "loja-2", user_id: "outra-pessoa" };
    visao.membro = false;
    await expect(chamar()).rejects.toThrow("forbidden");
    expect(visao.rpcs).toEqual([
      { nome: "is_shop_owner", args: { _shop_id: "loja-2", _user_id: "u1" } },
    ]);
    expect(g.iniciar).not.toHaveBeenCalled();
  });

  it("colega da mesma loja (só membro, sem gerência): forbidden, sem tentativa nem cookie", async () => {
    // o colega conectaria o Google DELE à agenda do outro e receberia os clientes
    visao.profissional = { id: PRO, shop_id: "loja-1", user_id: "outra-pessoa" };
    visao.membro = true;
    visao.dona = false;
    await expect(chamar()).rejects.toThrow("forbidden");
    expect(g.iniciar).not.toHaveBeenCalled();
    expect(g.cookie).not.toHaveBeenCalled();
  });

  it("gerente da loja (gerência, mas não dono/admin): forbidden, sem tentativa nem cookie", async () => {
    // conectar leva os clientes para a conta Google pessoal: fica com dono/admin
    visao.profissional = { id: PRO, shop_id: "loja-1", user_id: "outra-pessoa" };
    visao.gerente = true;
    await expect(chamar()).rejects.toThrow("forbidden");
    expect(g.iniciar).not.toHaveBeenCalled();
    expect(g.cookie).not.toHaveBeenCalled();
  });

  it("dono/admin da loja do profissional: pode conectar", async () => {
    visao.profissional = { id: PRO, shop_id: "loja-1", user_id: "outra-pessoa" };
    visao.dona = true;
    await chamar();
    expect(g.iniciar).toHaveBeenCalledWith("pro", PRO, "u1");
    expect(visao.rpcs).toEqual([
      { nome: "is_shop_owner", args: { _shop_id: "loja-1", _user_id: "u1" } },
    ]);
  });

  it("origem fora da lista: recusa sem abrir tentativa", async () => {
    await expect(chamar("https://outro-site.example.invalid")).rejects.toThrow("invalid_origin");
    expect(g.iniciar).not.toHaveBeenCalled();
  });
});
