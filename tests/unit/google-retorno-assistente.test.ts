import { readFileSync } from "node:fs";
import { beforeAll, describe, expect, it } from "vitest";

/** quem iniciou o fluxo (vai assinado no state de "pro" e "wiz") */
const QUEM = "99999999-9999-4999-8999-999999999999";

beforeAll(() => {
  // Segredo só de teste: assina/verifica o state.
  process.env.GOOGLE_CLIENT_ID = "cliente-teste";
  process.env.GOOGLE_CLIENT_SECRET = "segredo-de-teste-do-state";
});

// a 1ª importação do módulo é lenta sob carga (vários segundos): aquecida aqui, depois do segredo de teste
// acima, com orçamento próprio, para nenhum caso estourar o limite de 5 s ao importá-lo dentro de si
beforeAll(async () => {
  await import("@/lib/quest/google-calendar-api.server");
}, 60_000);

describe("Google num clique: volta segura ao assistente", () => {
  it("um consentimento pede Agenda E Contatos", async () => {
    const g = await import("@/lib/quest/google-calendar-api.server");
    expect(g.GOOGLE_CALENDAR_SCOPES).toContain("https://www.googleapis.com/auth/calendar.events");
    expect(g.GOOGLE_CALENDAR_SCOPES).toContain("https://www.googleapis.com/auth/contacts");
  });

  it("state 'wiz' assinado E com o cookie deste navegador volta ao /configurar", async () => {
    const g = await import("@/lib/quest/google-calendar-api.server");
    const state = g.signOAuthState("wiz", "11111111-1111-1111-1111-111111111111", QUEM);
    const cookie = state.split(".")[3];
    expect(g.destinoDoRetornoGoogle("https://brizu.com.br", state, cookie)).toBe(
      "https://brizu.com.br/configurar?passo=google",
    );
  });

  it("sem cookie, com cookie de outro fluxo, adulterado ou ausente volta ao perfil", async () => {
    const g = await import("@/lib/quest/google-calendar-api.server");
    const perfil = "https://brizu.com.br/professional/perfil";
    const wiz = g.signOAuthState("wiz", "11111111-1111-1111-1111-111111111111", QUEM);
    const outro = g.signOAuthState("wiz", "11111111-1111-1111-1111-111111111111", QUEM);
    // state capturado de outro navegador (sem o cookie) não leva ao assistente
    expect(g.destinoDoRetornoGoogle("https://brizu.com.br", wiz, undefined)).toBe(perfil);
    expect(g.destinoDoRetornoGoogle("https://brizu.com.br", wiz, outro.split(".")[3])).toBe(perfil);
    const pro = g.signOAuthState("pro", "11111111-1111-1111-1111-111111111111", QUEM);
    expect(g.destinoDoRetornoGoogle("https://brizu.com.br", pro, pro.split(".")[3])).toBe(perfil);
    expect(g.destinoDoRetornoGoogle("https://brizu.com.br", null, undefined)).toBe(perfil);
    expect(g.destinoDoRetornoGoogle("https://brizu.com.br", "lixo", "x")).toBe(perfil);
    // Trocar o tipo para "wiz" sem refazer a assinatura não vale.
    const forjado = pro.replace(/^pro./, "wiz.");
    expect(g.destinoDoRetornoGoogle("https://brizu.com.br", forjado, pro.split(".")[3])).toBe(
      perfil,
    );
  });

  it("origem do OAuth vem da lista do servidor: Host forjado vira a origem oficial", async () => {
    const g = await import("@/lib/quest/google-calendar-api.server");
    const antes = process.env.NODE_ENV;
    try {
      process.env.NODE_ENV = "production";
      expect(g.origemGoogleConfiavel("https://brizu.com.br")).toBe("https://brizu.com.br");
      expect(g.origemGoogleConfiavel("https://www.brizu.com.br/x")).toBe(
        "https://www.brizu.com.br",
      );
      expect(g.origemGoogleConfiavel("https://atacante.example")).toBe("https://brizu.com.br");
      expect(g.origemGoogleConfiavel("http://localhost:3100")).toBe("https://brizu.com.br");
      expect(g.origemGoogleConfiavel("javascript:alert(1)")).toBe("https://brizu.com.br");
      expect(g.origemGoogleConfiavel(null)).toBe("https://brizu.com.br");
      process.env.NODE_ENV = "development";
      expect(g.origemGoogleConfiavel("http://localhost:3100")).toBe("http://localhost:3100");
      expect(g.origemGoogleConfiavel("https://atacante.example")).toBe("https://brizu.com.br");
    } finally {
      process.env.NODE_ENV = antes;
    }
  });

  it("a URL do Google nunca leva redirect_uri de terceiro", async () => {
    const g = await import("@/lib/quest/google-calendar-api.server");
    const antes = process.env.NODE_ENV;
    try {
      process.env.NODE_ENV = "production";
      const u = new URL(g.buildAuthorizationUrl("s", "https://atacante.example"));
      expect(u.searchParams.get("redirect_uri")).toBe(
        "https://brizu.com.br/auth/callback/google-calendar",
      );
    } finally {
      process.env.NODE_ENV = antes;
    }
  });

  it("a troca do código usa exatamente o endereço do retorno que recebeu o Google", async () => {
    const g = await import("@/lib/quest/google-calendar-api.server");
    const antes = process.env.GOOGLE_REDIRECT_URI;
    try {
      delete process.env.GOOGLE_REDIRECT_URI;
      // authorize (perfil, assistente E convite) aponta para o retorno principal
      const u = new URL(g.buildAuthorizationUrl("s", "https://brizu.com.br"));
      expect(u.searchParams.get("redirect_uri")).toBe(
        g.redirectUriDoRetorno("https://brizu.com.br", "/auth/callback/google-calendar"),
      );
      expect(
        g.redirectUriDoRetorno("https://brizu.com.br", "/api/public/google-calendar/callback"),
      ).toBe("https://brizu.com.br/api/public/google-calendar/callback");
      process.env.GOOGLE_REDIRECT_URI = "https://brizu.com.br/api/public/google-calendar/callback";
      const u2 = new URL(g.buildAuthorizationUrl("s", "https://brizu.com.br"));
      expect(u2.searchParams.get("redirect_uri")).toBe(
        g.redirectUriDoRetorno("https://brizu.com.br", "/api/public/google-calendar/callback"),
      );
    } finally {
      if (antes === undefined) delete process.env.GOOGLE_REDIRECT_URI;
      else process.env.GOOGLE_REDIRECT_URI = antes;
    }
    const inv = readFileSync("src/routes/api/public/google-calendar/invite.ts", "utf8");
    expect(inv).toContain("buildAuthorizationUrl(state");
  });

  it("convite, perfil e assistente: o redirect_uri do authorize é o MESMO da troca do código", async () => {
    const g = await import("@/lib/quest/google-calendar-api.server");
    const antes = process.env.GOOGLE_REDIRECT_URI;
    const casos: [string | undefined, string][] = [
      [undefined, "/auth/callback/google-calendar"],
      ["https://brizu.com.br/auth/callback/google-calendar", "/auth/callback/google-calendar"],
      [
        "https://brizu.com.br/api/public/google-calendar/callback",
        "/api/public/google-calendar/callback",
      ],
    ];
    try {
      for (const [env, retorno] of casos) {
        if (env === undefined) delete process.env.GOOGLE_REDIRECT_URI;
        else process.env.GOOGLE_REDIRECT_URI = env;
        for (const kind of ["pro", "wiz", "invite"] as const) {
          const st = g.signOAuthState(
            kind,
            "11111111-1111-1111-1111-111111111111",
            kind === "invite" ? undefined : QUEM,
          );
          const enviado = new URL(
            g.buildAuthorizationUrl(st, "https://brizu.com.br"),
          ).searchParams.get("redirect_uri");
          // O Google devolve exatamente para "enviado"; o retorno daquele caminho troca com:
          expect(new URL(enviado!).pathname).toBe(retorno);
          expect(g.redirectUriDoRetorno("https://brizu.com.br", retorno)).toBe(enviado);
        }
      }
    } finally {
      if (antes === undefined) delete process.env.GOOGLE_REDIRECT_URI;
      else process.env.GOOGLE_REDIRECT_URI = antes;
    }
  });

  it("cada conexão tem o próprio cookie: duas abas não se atrapalham", async () => {
    const g = await import("@/lib/quest/google-calendar-api.server");
    const a = g.signOAuthState("wiz", "11111111-1111-1111-1111-111111111111", QUEM);
    const b = g.signOAuthState("pro", "11111111-1111-1111-1111-111111111111", QUEM);
    expect(g.nomeCookieOAuth(a)).not.toBe(g.nomeCookieOAuth(b));
    expect(g.nomeCookieOAuth(a)).toMatch(/^dz23_gcal_oauth_[a-f0-9]{16}$/);
    expect(g.nomeCookieOAuth("lixo")).toBe("dz23_gcal_oauth");
    for (const arq of [
      "src/routes/api/professionals/$professionalId/google-calendar/connect.ts",
      "src/routes/api/public/google-calendar/invite.ts",
      "src/lib/google/google-calendar.functions.ts",
      "src/routes/auth/callback/google-calendar.ts",
      "src/routes/api/public/google-calendar/callback.ts",
    ]) {
      const s = readFileSync(arq, "utf8");
      expect(s).toContain("nomeCookieOAuth(state)");
      expect(s).not.toContain("Cookie(gcal.OAUTH_STATE_COOKIE");
    }
  });

  it("os dois retornos do Google usam o destino assinado", () => {
    for (const arq of [
      "src/routes/auth/callback/google-calendar.ts",
      "src/routes/api/public/google-calendar/callback.ts",
    ]) {
      const t = readFileSync(arq, "utf8");
      expect(t).toContain("destinoDoRetornoGoogle(origin, state, stateCookie)");
      expect(t).toContain("origemGoogleConfiavel(url.origin)");
      expect(t).not.toContain("url.host");
      // Response.redirect tem cabeçalhos imutáveis: apagar o cookie virava erro 500.
      expect(t).not.toContain("Response.redirect(");
      // o cookie é consumido antes do primeiro redirect (inclusive o de erro)
      expect(t.indexOf("deleteCookie(")).toBeLessThan(t.indexOf("if (errParam)"));
    }
  });
});
