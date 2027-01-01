import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Aquece a compilação fora do tempo dos casos: sem isto o primeiro a importava e
// passava de 5 s no contêiner cheio. Cada caso ainda reavalia o módulo (resetModules).
await import("@/lib/conta/turnstile.server");
vi.resetModules();

const fetchOriginal = globalThis.fetch;
const ambiente = { ...process.env };
let resposta: () => Response | Promise<Response>;
const chamadas: Array<{ url: string; corpo: string }> = [];

beforeEach(() => {
  chamadas.length = 0;
  resposta = () =>
    new Response(JSON.stringify({ success: true, action: "agendar", hostname: "brizu.com.br" }));
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    chamadas.push({ url: String(url), corpo: String(init?.body ?? "") });
    return resposta();
  }) as typeof fetch;
  process.env["TURNSTILE_SECRET"] = "0x4AAAAAAA-segredo-de-teste-unitario";
  process.env["TURNSTILE_SITE_KEY"] = "0x4AAAAAAA-chave-do-site";
  process.env["TURNSTILE_HOSTNAMES"] = "brizu.com.br,www.brizu.com.br";
});
afterEach(() => {
  globalThis.fetch = fetchOriginal;
  process.env = { ...ambiente };
  vi.resetModules();
});

async function verificar(
  token: string | null,
  acao: "agendar" | "login_whatsapp" | "resgate" = "agendar",
) {
  const { verificarTurnstile } = await import("@/lib/conta/turnstile.server");
  return verificarTurnstile(token, acao, "203.0.113.7");
}

describe("Turnstile: uma fonte só de configuração", () => {
  it.each([
    ["só o segredo", "TURNSTILE_SITE_KEY"],
    ["só a chave do site", "TURNSTILE_SECRET"],
  ])("configuração parcial (%s): falha FECHADA, nunca desligada", async (_n, falta) => {
    delete process.env[falta];
    process.env["NODE_ENV"] = "production";
    const { configTurnstile, verificarTurnstile } = await import("@/lib/conta/turnstile.server");
    expect(configTurnstile()).toMatchObject({ estado: "invalida", ativo: false });
    expect(await verificarTurnstile("tok", "agendar")).toEqual({
      ok: false,
      motivo: "indisponivel",
    });
    expect(chamadas).toHaveLength(0);
  });

  it("chave de teste em produção: falha FECHADA (não aceita sem verificar)", async () => {
    process.env["NODE_ENV"] = "production";
    process.env["TURNSTILE_SITE_KEY"] = "1x00000000000000000000AA";
    const { verificarTurnstile } = await import("@/lib/conta/turnstile.server");
    expect(await verificarTurnstile("tok", "agendar")).toEqual({
      ok: false,
      motivo: "indisponivel",
    });
  });

  it("captcha do Supabase declarado SEM chaves: inválido também no PC (sem chave de teste)", async () => {
    delete process.env["TURNSTILE_SITE_KEY"];
    delete process.env["TURNSTILE_SECRET"];
    process.env["NODE_ENV"] = "development";
    process.env["TURNSTILE_SUPABASE"] = "1";
    const { configTurnstile } = await import("@/lib/conta/turnstile.server");
    expect(configTurnstile()).toMatchObject({ estado: "invalida", ativo: false });
  });

  it("nenhuma chave em produção: inválida (só desliga com TURNSTILE_DESLIGADO=1)", async () => {
    delete process.env["TURNSTILE_SITE_KEY"];
    delete process.env["TURNSTILE_SECRET"];
    process.env["NODE_ENV"] = "production";
    const { configTurnstile } = await import("@/lib/conta/turnstile.server");
    expect(configTurnstile().estado).toBe("invalida");
  });

  it("produção com chave secreta de TESTE: ignorada (não aprova qualquer token)", async () => {
    process.env["NODE_ENV"] = "production";
    process.env["TURNSTILE_SECRET"] = "1x0000000000000000000000000000000AA";
    const { configTurnstile } = await import("@/lib/conta/turnstile.server");
    expect(configTurnstile().ativo).toBe(false);
  });

  it("produção com chave do SITE de teste: desligado (o token dela nunca passaria)", async () => {
    process.env["NODE_ENV"] = "production";
    process.env["TURNSTILE_SITE_KEY"] = "1x00000000000000000000AA";
    const { configTurnstile } = await import("@/lib/conta/turnstile.server");
    expect(configTurnstile().ativo).toBe(false);
  });

  it("captcha do e-mail (Supabase) só liga com TURNSTILE_SUPABASE=1 e a proteção ativa", async () => {
    process.env["NODE_ENV"] = "production";
    const { configTurnstile } = await import("@/lib/conta/turnstile.server");
    expect(configTurnstile().supabase).toBe(false);
    process.env["TURNSTILE_SUPABASE"] = "1";
    expect(configTurnstile().supabase).toBe(true);
    delete process.env["TURNSTILE_SECRET"];
    expect(configTurnstile().supabase).toBe(false);
  });

  it("a tela recebe a chave do site só quando o servidor exige o token", async () => {
    process.env["NODE_ENV"] = "production";
    const { configTurnstile } = await import("@/lib/conta/turnstile.server");
    expect(configTurnstile()).toMatchObject({
      ativo: true,
      chaveDoSite: "0x4AAAAAAA-chave-do-site",
    });
  });
});

describe("Turnstile no servidor (siteverify)", () => {
  it("token válido, da ação certa e do domínio permitido: aprova", async () => {
    expect(await verificar("tok")).toEqual({ ok: true });
    expect(chamadas[0]?.url).toBe("https://challenges.cloudflare.com/turnstile/v0/siteverify");
    expect(chamadas[0]?.corpo).toContain("response=tok");
    expect(chamadas[0]?.corpo).toContain("remoteip=203.0.113.7");
  });

  it("sem token: recusa sem chamar a Cloudflare", async () => {
    expect(await verificar(null)).toEqual({ ok: false, motivo: "sem_token" });
    expect(chamadas).toHaveLength(0);
  });

  it("token de outra tela (action diferente): recusa", async () => {
    expect(await verificar("tok", "login_whatsapp")).toEqual({ ok: false, motivo: "recusado" });
    expect(await verificar("tok", "resgate")).toEqual({ ok: false, motivo: "recusado" });
  });

  it("domínio fora da lista: recusa", async () => {
    resposta = () =>
      new Response(JSON.stringify({ success: true, action: "agendar", hostname: "evil.example" }));
    expect(await verificar("tok")).toEqual({ ok: false, motivo: "recusado" });
  });

  it("token já usado ou vencido (success false): recusa", async () => {
    resposta = () =>
      new Response(JSON.stringify({ success: false, "error-codes": ["timeout-or-duplicate"] }));
    expect(await verificar("tok")).toEqual({ ok: false, motivo: "recusado" });
  });

  it("Cloudflare fora do ar: fecha como indisponível", async () => {
    resposta = () => {
      throw new Error("rede");
    };
    expect(await verificar("tok")).toEqual({ ok: false, motivo: "indisponivel" });
  });

  it("segredo real sem lista de domínios nem SITE_ORIGIN: fecha (configuração incompleta)", async () => {
    process.env["TURNSTILE_HOSTNAMES"] = "";
    delete process.env["SITE_ORIGIN"];
    expect(await verificar("tok")).toEqual({ ok: false, motivo: "indisponivel" });
  });

  it("sem lista de domínios: usa o domínio de SITE_ORIGIN (e o www)", async () => {
    process.env["TURNSTILE_HOSTNAMES"] = "";
    process.env["SITE_ORIGIN"] = "https://www.brizu.com.br";
    expect(await verificar("tok")).toEqual({ ok: true });
    resposta = () =>
      new Response(JSON.stringify({ success: true, action: "agendar", hostname: "evil.example" }));
    expect(await verificar("tok")).toEqual({ ok: false, motivo: "recusado" });
  });

  it("Cloudflare responde 5xx (corpo não JSON): indisponível, não 'robô'", async () => {
    resposta = () => new Response("erro interno", { status: 502 });
    expect(await verificar("tok")).toEqual({ ok: false, motivo: "indisponivel" });
  });

  it.each([["{}"], ["[]"], ["null"], ['"texto"'], ['{"success":"true"}']])(
    "resposta 200 fora do formato (%s): indisponível, não 'robô'",
    async (corpo) => {
      resposta = () => new Response(corpo, { status: 200 });
      expect(await verificar("tok")).toEqual({ ok: false, motivo: "indisponivel" });
    },
  );

  it("não manda idempotency_key aleatória ao siteverify", async () => {
    await verificar("tok");
    expect(chamadas[0]?.corpo).not.toContain("idempotency_key");
  });

  it("produção sem as chaves: falha FECHADA (configuração perdida não vira desligado)", async () => {
    delete process.env["TURNSTILE_SECRET"];
    delete process.env["TURNSTILE_SITE_KEY"];
    process.env["NODE_ENV"] = "production";
    expect(await verificar(null)).toEqual({ ok: false, motivo: "indisponivel" });
  });

  it("produção sem as chaves e TURNSTILE_DESLIGADO=1: desligado de propósito", async () => {
    delete process.env["TURNSTILE_SECRET"];
    delete process.env["TURNSTILE_SITE_KEY"];
    process.env["NODE_ENV"] = "production";
    process.env["TURNSTILE_DESLIGADO"] = "1";
    expect(await verificar(null)).toEqual({ ok: true, desligado: true });
  });

  it("servidor de desenvolvimento sem segredo: usa a chave de teste da Cloudflare", async () => {
    delete process.env["TURNSTILE_SECRET"];
    delete process.env["TURNSTILE_SITE_KEY"];
    process.env["NODE_ENV"] = "development";
    resposta = () => new Response(JSON.stringify({ success: true, hostname: "example.com" }));
    expect(await verificar("XXXX.DUMMY.TOKEN.XXXX")).toEqual({ ok: true });
    expect(chamadas[0]?.corpo).toContain("secret=1x0000000000000000000000000000000AA");
  });
});
