import { beforeEach, describe, expect, it, vi } from "vitest";

/*
 * Rota do convite do Google (src/routes/api/public/google-calendar/invite.ts)
 * rodando de verdade (correção 11: comportamento, não texto). O módulo do
 * Google, o limite de requisições e o cookie são simulados; o que se confere é
 * o que a rota FAZ: abrir o link não gasta o convite, o clique só vale vindo da
 * página do Brizu e a configuração é conferida antes de gastar o convite.
 */
const g = vi.hoisted(() => ({
  aceitar: vi.fn(),
  env: { clientId: "id-sintetico", clientSecret: "segredo-sintetico" } as {
    clientId?: string;
    clientSecret?: string;
  },
  confiavel: vi.fn(),
  cookie: vi.fn(),
  rate: vi.fn(),
}));

vi.mock("@/lib/infra/rate-limit.server", () => ({
  checkRateLimit: g.rate,
  getClientIp: () => "synthetic-loopback",
  tooManyRequests: () => new Response(null, { status: 429 }),
}));
vi.mock("@tanstack/react-start/server", () => ({ setCookie: g.cookie }));
vi.mock("@/lib/quest/google-calendar-api.server", () => ({
  aceitarConviteGoogle: g.aceitar,
  getGoogleEnv: () => g.env,
  origemGoogleConfiavel: g.confiavel,
  nomeCookieOAuth: (state: string) => `gcal_oauth_${state.split(".")[3]}`,
  oauthStateCookieOptions: () => ({ httpOnly: true }),
  buildAuthorizationUrl: (state: string, origem: string) =>
    `https://accounts.google.com/o/oauth2/v2/auth?state=${state}&from=${origem}`,
}));

import { Route } from "@/routes/api/public/google-calendar/invite";

type Handler = (c: { request: Request }) => Promise<Response>;
const handlers = (Route.options.server as { handlers: { GET: Handler; POST: Handler } }).handlers;
const BASE = "https://brizu.example.invalid";
const TOKEN = "Tk_sintetico-0123456789abcdef";
const STATE = "p1.123.assinatura.nonce-da-tentativa";

const abrir = (token = TOKEN) =>
  handlers.GET({
    request: new Request(
      `${BASE}/api/public/google-calendar/invite?t=${encodeURIComponent(token)}`,
    ),
  });
const clicar = (opcoes: { origem?: string | null; token?: string } = {}) => {
  const corpo = new URLSearchParams({ t: opcoes.token ?? TOKEN });
  const headers: Record<string, string> = {
    "content-type": "application/x-www-form-urlencoded",
  };
  const origem = opcoes.origem === undefined ? BASE : opcoes.origem;
  if (origem !== null) headers.origin = origem;
  return handlers.POST({
    request: new Request(`${BASE}/api/public/google-calendar/invite`, {
      method: "POST",
      headers,
      body: corpo,
    }),
  });
};

beforeEach(() => {
  g.aceitar.mockReset().mockResolvedValue({ professionalId: "p1", state: STATE });
  g.confiavel.mockReset().mockImplementation((o: string) => (o === BASE ? BASE : null));
  g.cookie.mockReset();
  g.rate.mockReset().mockResolvedValue({ allowed: true });
  g.env = { clientId: "id-sintetico", clientSecret: "segredo-sintetico" };
});

describe("convite do Google: abrir o link (GET)", () => {
  it("mostra a página com o botão e NÃO gasta o convite", async () => {
    const r = await abrir();
    expect(r.status).toBe(200);
    const html = await r.text();
    expect(html).toContain('method="post"');
    expect(html).toContain(`value="${TOKEN}"`);
    expect(g.aceitar).not.toHaveBeenCalled();
    expect(g.cookie).not.toHaveBeenCalled();
  });

  it("cabeçalhos: Origin do clique funciona (same-origin) e o formulário só vai ao Brizu e ao Google", async () => {
    const r = await abrir();
    // no-referrer faria o navegador mandar "Origin: null" e recusar o clique
    expect(r.headers.get("referrer-policy")).toBe("same-origin");
    expect(r.headers.get("content-security-policy")).toContain(
      "form-action 'self' https://accounts.google.com",
    );
    expect(r.headers.get("cache-control")).toBe("no-store");
  });

  it.each(["", "curto", "x".repeat(201), "<script>alert(1)</script>-xxxxxxxx"])(
    "token inválido (%j): 410, sem gastar nada",
    async (token) => {
      const r = await abrir(token);
      expect(r.status).toBe(410);
      expect(g.aceitar).not.toHaveBeenCalled();
    },
  );
});

describe("convite do Google: clique (POST)", () => {
  it("vindo da página do Brizu: aceita o convite, grava o cookie da tentativa e leva ao Google", async () => {
    const r = await clicar();
    expect(r.status).toBe(303);
    expect(g.aceitar).toHaveBeenCalledTimes(1);
    expect(g.aceitar).toHaveBeenCalledWith(TOKEN);
    expect(g.cookie).toHaveBeenCalledWith("gcal_oauth_nonce-da-tentativa", "nonce-da-tentativa", {
      httpOnly: true,
    });
    expect(r.headers.get("location")).toBe(
      `https://accounts.google.com/o/oauth2/v2/auth?state=${STATE}&from=${BASE}`,
    );
  });

  it.each<[string | null, string]>([
    [null, "sem Origin"],
    ["null", "Origin nula"],
    ["https://outro-site.example.invalid", "outro site"],
  ])("Origin %j (%s): 403 e o convite NÃO é gasto", async (origem) => {
    const r = await clicar({ origem });
    expect(r.status).toBe(403);
    expect(g.aceitar).not.toHaveBeenCalled();
  });

  it.each([
    [{ clientId: "", clientSecret: "segredo" }],
    [{ clientId: "id", clientSecret: "" }],
    [{}],
  ])("Google mal configurado (%j): 503 ANTES de gastar o convite", async (env) => {
    g.env = env;
    const r = await clicar();
    expect(r.status).toBe(503);
    expect(g.aceitar).not.toHaveBeenCalled();
  });

  it("token inválido no formulário: 410, sem aceite", async () => {
    const r = await clicar({ token: "curto" });
    expect(r.status).toBe(410);
    expect(g.aceitar).not.toHaveBeenCalled();
  });

  it("convite já usado ou desconhecido: 410, sem cookie", async () => {
    g.aceitar.mockResolvedValue(null);
    const r = await clicar();
    expect(r.status).toBe(410);
    expect(g.cookie).not.toHaveBeenCalled();
  });

  it("falha do banco no aceite: 503 (o link continua valendo), sem cookie", async () => {
    g.aceitar.mockRejectedValue(new Error("banco fora"));
    const r = await clicar();
    expect(r.status).toBe(503);
    expect(g.cookie).not.toHaveBeenCalled();
  });

  it("limite de cliques estourado: 429, sem aceite", async () => {
    g.rate.mockResolvedValue({ allowed: false, retryAfter: 60 });
    const r = await clicar();
    expect(r.status).toBe(429);
    expect(g.aceitar).not.toHaveBeenCalled();
  });
});
