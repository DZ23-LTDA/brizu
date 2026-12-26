import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { funcao, permissoes } from "../support/schema-brizu";

const banco = vi.hoisted(() => ({
  sb: null as null | ReturnType<typeof import("../setup/supabase-mock").makeSupabaseMock>,
}));
vi.mock("@/integrations/supabase/client.server", async () => {
  const { makeSupabaseMock } = await import("../setup/supabase-mock");
  // mock único em modo estrito, sem tabelas: qualquer acesso ao banco falharia
  banco.sb = makeSupabaseMock({}, { gravar: true });
  return { supabaseAdmin: banco.sb };
});

// fronteiras de segurança puras: nenhum caso pode tocar o banco (um acesso que
// antes estourava com `{}` agora falharia em silêncio; aqui ele vira falha)
afterEach(() => {
  expect(banco.sb?.chamadas ?? []).toEqual([]);
  expect(banco.sb?.chamadasRpc ?? []).toEqual([]);
});

// a 1ª importação destes módulos é lenta sob carga (o do Google, ~5 s, puxa o cliente
// do Supabase e o logger; o da Stripe, o SDK; o do servidor, as rotas): aquecida aqui,
// com orçamento próprio, para nenhum caso estourar o limite de 5 s ao importá-los dentro
// de si. Nenhum deles lê o segredo do Google ao carregar (só ao assinar), e nenhum toca
// o banco ao carregar (o afterEach confere)
beforeAll(async () => {
  await import("@/lib/quest/google-calendar-api.server");
  await import("@/lib/financeiro/stripe.server");
  await import("@/server");
}, 60_000);

describe("security boundaries", () => {
  beforeEach(() => {
    process.env["GOOGLE_CLIENT_SECRET"] = "test-google-client-secret-with-enough-entropy";
  });

  afterEach(() => {
    delete process.env["GOOGLE_CLIENT_SECRET"];
    vi.restoreAllMocks();
  });

  it("binds Google OAuth state to the browser nonce", async () => {
    const gcal = await import("@/lib/quest/google-calendar-api.server");
    const quem = "22222222-2222-4222-8222-222222222222";
    const state = gcal.signOAuthState("pro", "11111111-1111-4111-8111-111111111111", quem);
    const nonce = state.split(".")[3];

    expect(gcal.verifyOAuthStateCookie(state, nonce)).toMatchObject({
      ok: true,
      kind: "pro",
      refId: "11111111-1111-4111-8111-111111111111",
      iniciador: quem,
    });
    // pro/wiz sem usuário, ou convite com usuário: nem assina
    expect(() => gcal.signOAuthState("pro", "11111111-1111-4111-8111-111111111111")).toThrow(
      "google_oauth_iniciador_invalido",
    );
    expect(() =>
      gcal.signOAuthState("invite", "11111111-1111-4111-8111-111111111111", quem),
    ).toThrow("google_oauth_iniciador_invalido");
    expect(gcal.verifyOAuthStateCookie(state, "0".repeat(48))).toEqual({ ok: false });
    expect(gcal.verifyOAuthStateCookie(state, undefined)).toEqual({ ok: false });
  });

  it("rejects unsigned and oversized Stripe webhook bodies before parsing", async () => {
    const { STRIPE_WEBHOOK_MAX_BYTES, verifyWebhook } =
      await import("@/lib/financeiro/stripe.server");
    await expect(verifyWebhook(new Request("https://example.test"), "sandbox")).rejects.toThrow(
      "Missing signature",
    );

    const oversized = new Request("https://example.test", {
      method: "POST",
      headers: {
        "stripe-signature": "t=1,v1=00",
        "content-length": String(STRIPE_WEBHOOK_MAX_BYTES + 1),
      },
      body: "{}",
    });
    await expect(verifyWebhook(oversized, "sandbox")).rejects.toThrow("Webhook body too large");
  });

  it("prevents HTML responses from being framed", async () => {
    const { withHtmlSecurityHeaders } = await import("@/server");
    const response = withHtmlSecurityHeaders(
      new Response("<html></html>", {
        headers: { "content-type": "text/html; charset=utf-8" },
      }),
    );
    expect(response.headers.get("x-frame-options")).toBe("DENY");
    expect(response.headers.get("content-security-policy")).toContain("frame-ancestors 'none'");
  });

  it("CSP libera o Supabase configurado e não fixa o projeto de nuvem antigo", async () => {
    const { withHtmlSecurityHeaders, supabaseOrigem } = await import("@/server");
    const csp =
      withHtmlSecurityHeaders(
        new Response("<html></html>", { headers: { "content-type": "text/html" } }),
      ).headers.get("content-security-policy") ?? "";
    expect(csp).not.toContain("ldenvqayxdgxkiawcgqu");
    const origem = supabaseOrigem();
    if (origem) {
      expect(csp).toMatch(new RegExp(`connect-src [^;]*${origem.replace(/[.:/]/g, "\\$&")}`));
      expect(csp).toMatch(new RegExp(`img-src [^;]*${origem.replace(/[.:/]/g, "\\$&")}`));
      // realtime (ws:// ou wss://) precisa estar listado à parte
      const ws = origem.replace(/^http/, "ws");
      expect(csp).toMatch(new RegExp(`connect-src [^;]*${ws.replace(/[.:/]/g, "\\$&")}`));
    }
    // sem Supabase em http, o navegador ainda força https nas demais chamadas
    if (!origem?.startsWith("http://")) expect(csp).toContain("upgrade-insecure-requests");
  });

  it("imagem de host de fora é barrada pela CSP (sem curinga nem https: aberto)", async () => {
    const { withHtmlSecurityHeaders } = await import("@/server");
    const csp = withHtmlSecurityHeaders(
      new Response("<html></html>", { headers: { "content-type": "text/html" } }),
    ).headers.get("content-security-policy")!;
    const fontes = /img-src ([^;]*)/.exec(csp)![1]!.split(" ");
    for (const f of fontes)
      expect(f).toMatch(/^('self'|data:|blob:|https?:\/\/(\*\.)?[a-z0-9-]+([.:][a-z0-9-]+)*)$/);
    expect(fontes).not.toContain("https:");
    expect(fontes.filter((f) => f.includes("*"))).toEqual(["https://*.google-analytics.com"]);
  });

  it("CSP: script embutido só com o código desta resposta; sem código, nenhum (R64, A10)", async () => {
    const { withHtmlSecurityHeaders } = await import("@/server");
    const html = () => new Response("<html></html>", { headers: { "content-type": "text/html" } });
    const scripts = (r: Response) =>
      /script-src ([^;]*)/.exec(r.headers.get("content-security-policy")!)![1]!.split(" ");
    expect(scripts(withHtmlSecurityHeaders(html(), "abc="))).toContain("'nonce-abc='");
    for (const r of [withHtmlSecurityHeaders(html(), "abc="), withHtmlSecurityHeaders(html())]) {
      expect(scripts(r)).not.toContain("'unsafe-inline'");
      expect(scripts(r)).not.toContain("'unsafe-eval'");
    }
    expect(scripts(withHtmlSecurityHeaders(html())).join(" ")).not.toContain("nonce");
  });

  it("a página com código não vai a cache compartilhado; arquivo e no-store seguem como estão", async () => {
    const { semCacheCompartilhado } = await import("@/server");
    const cache = (tipo: string, valor?: string) =>
      semCacheCompartilhado(
        new Response("x", {
          headers: { "content-type": tipo, ...(valor ? { "cache-control": valor } : {}) },
        }),
      ).headers.get("cache-control");
    expect(cache("text/html; charset=utf-8")).toBe("private, no-cache");
    expect(cache("text/html", "public, max-age=300, s-maxage=600")).toBe("private, no-cache");
    expect(cache("text/html", "no-store, private")).toBe("no-store, private");
    expect(cache("text/css", "public, max-age=60")).toBe("public, max-age=60");
  });

  it("mídia: só da própria página, o blob do áudio recebido incluído", async () => {
    const { withHtmlSecurityHeaders } = await import("@/server");
    const csp = withHtmlSecurityHeaders(
      new Response("<html></html>", { headers: { "content-type": "text/html" } }),
    ).headers.get("content-security-policy")!;
    expect(/media-src ([^;]*)/.exec(csp)![1]).toBe("'self' blob:");
  });

  it("limits detailed plan state to members of the requested shop", () => {
    // Antes: texto da migração legada 20261008233500_plan_state_membership_privacy.
    // Agora: corpo final de dz23_plan_state e permissões finais de get_effective_plan.
    const planState = funcao("public.dz23_plan_state");
    expect(planState).toContain("member.user_id = auth.uid()");
    expect(planState).toContain("owner_shop.owner_id = auth.uid()");
    expect(permissoes("FUNCTION public.get_effective_plan(_shop_id uuid)")).toEqual([
      "REVOKE ALL ON FUNCTION public.get_effective_plan(_shop_id uuid) FROM PUBLIC;",
      "GRANT ALL ON FUNCTION public.get_effective_plan(_shop_id uuid) TO service_role;",
    ]);
  });
});

describe("cabeçalhos de segurança das páginas", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });
  const html = () => new Response("<p>oi</p>", { headers: { "content-type": "text/html" } });

  it("nosniff e referrer-policy sempre; sem HSTS se o deploy não ligar", async () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("HSTS_ENABLED", "");
    const { withHtmlSecurityHeaders } = await import("../../src/server");
    const r = withHtmlSecurityHeaders(html());
    expect(r.headers.get("x-content-type-options")).toBe("nosniff");
    expect(r.headers.get("referrer-policy")).toBe("strict-origin");
    expect(r.headers.get("strict-transport-security")).toBeNull();
    const herdado = withHtmlSecurityHeaders(
      new Response("{}", {
        headers: {
          "content-type": "application/json",
          "strict-transport-security": "max-age=63072000; includeSubDomains; preload",
        },
      }),
    );
    expect(herdado.headers.get("strict-transport-security")).toBeNull();
  });

  it("JSON, CSS e imagem também levam nosniff e referrer-policy (sem CSP)", async () => {
    const { withHtmlSecurityHeaders } = await import("../../src/server");
    for (const tipo of ["application/json", "text/css", "image/webp"]) {
      const r = withHtmlSecurityHeaders(new Response("x", { headers: { "content-type": tipo } }));
      expect(r.headers.get("x-content-type-options")).toBe("nosniff");
      expect(r.headers.get("referrer-policy")).toBe("strict-origin");
      expect(r.headers.get("content-security-policy")).toBeNull();
    }
    const redir = withHtmlSecurityHeaders(Response.redirect("https://brizu.com.br/x", 302));
    expect(redir.status).toBe(302);
    expect(redir.headers.get("location")).toBe("https://brizu.com.br/x");
  });

  it("política fraca vinda de antes é trocada; 204/304 sem corpo; HSTS também em JSON", async () => {
    vi.stubEnv("HSTS_ENABLED", "true");
    const { withHtmlSecurityHeaders } = await import("../../src/server");
    const fraca = withHtmlSecurityHeaders(
      new Response("{}", {
        headers: {
          "content-type": "application/json",
          "referrer-policy": "unsafe-url",
          "x-content-type-options": "",
        },
      }),
    );
    expect(fraca.headers.get("referrer-policy")).toBe("strict-origin");
    expect(fraca.headers.get("x-content-type-options")).toBe("nosniff");
    expect(fraca.headers.get("strict-transport-security")).toBe("max-age=31536000");
    for (const status of [204, 304]) {
      const r = withHtmlSecurityHeaders(new Response(null, { status }));
      expect(r.status).toBe(status);
      expect(r.headers.get("x-content-type-options")).toBe("nosniff");
    }
  });

  it("redirect de www para o domínio principal também leva os cabeçalhos", async () => {
    const servidor = (await import("../../src/server")).default;
    const r = await servidor.fetch(
      new Request("https://www.brizu.com.br/planos", { headers: { host: "www.brizu.com.br" } }),
      {},
      {},
    );
    expect([301, 302, 307, 308]).toContain(r.status);
    expect(r.headers.get("x-content-type-options")).toBe("nosniff");
  });

  it("HSTS só com HSTS_ENABLED=true", async () => {
    vi.stubEnv("HSTS_ENABLED", "true");
    const { withHtmlSecurityHeaders } = await import("../../src/server");
    expect(withHtmlSecurityHeaders(html()).headers.get("strict-transport-security")).toBe(
      "max-age=31536000",
    );
  });
});
