/**
 * Cadastro Incorporado (Embedded Signup) — passos de rede, com a Graph API
 * SIMULADA (payloads fixos). NOT_VERIFIED contra a Meta real (entra na R046): o
 * formato dos endpoints e os códigos de erro seguem a documentação da Graph; o
 * handshake vivo é conferido no servidor.
 *
 * Foco de segurança testado aqui: o client_secret vai no CORPO do POST, nunca na
 * URL; o token do negócio vai só no cabeçalho Authorization, nunca na URL.
 */
import { describe, expect, it, vi } from "vitest";
import {
  FalhaNoCadastroIncorporado,
  TEXTO_FALHA_ES,
  graphBaseDaVersao,
  inscreverAppNoWaba,
  registrarNumeroCloud,
  trocarCodePorToken,
  type ConfigDaPlataformaMeta,
} from "@/lib/atendimento/embedded-signup.server";

const CONFIG: ConfigDaPlataformaMeta = {
  appId: "app-123",
  appSecret: "secret-super-xyz",
  graphBase: "https://graph.facebook.com/v21.0",
};
const CODE = "AQD-code-de-uso-unico";
const BUSINESS_TOKEN = "EAAB-business-token-da-loja";
const PN = "123456789012345";
const WABA = "998877665544";

function resposta(status: number, corpo: unknown) {
  return new Response(JSON.stringify(corpo), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function graph(...respostas: Array<Response | Error>) {
  const fn = vi.fn();
  for (const r of respostas) {
    if (r instanceof Error) fn.mockRejectedValueOnce(r);
    else fn.mockResolvedValueOnce(r);
  }
  return fn as unknown as typeof fetch & ReturnType<typeof vi.fn>;
}

describe("trocarCodePorToken", () => {
  it("troca o code pelo token; secret no corpo, nunca na URL", async () => {
    const f = graph(resposta(200, { access_token: BUSINESS_TOKEN, token_type: "bearer" }));
    await expect(trocarCodePorToken(CONFIG, CODE, f)).resolves.toEqual({
      ok: true,
      businessToken: BUSINESS_TOKEN,
    });
    const [url, init] = f.mock.calls[0]!;
    expect(String(url)).toBe("https://graph.facebook.com/v21.0/oauth/access_token");
    // o segredo e o code NUNCA na URL
    expect(String(url)).not.toContain(CONFIG.appSecret);
    expect(String(url)).not.toContain(CODE);
    const i = init as RequestInit;
    expect(i.method).toBe("POST");
    expect((i.headers as Record<string, string>)["Content-Type"]).toBe(
      "application/x-www-form-urlencoded",
    );
    const corpo = String(i.body);
    expect(corpo).toContain(`client_id=${CONFIG.appId}`);
    expect(corpo).toContain("client_secret=secret-super-xyz");
    expect(corpo).toContain("code=AQD-code-de-uso-unico");
    expect(i.signal).toBeInstanceOf(AbortSignal);
  });

  it("sem App ID ou App Secret: config_ausente, sem chamar a Meta", async () => {
    const f = graph();
    await expect(trocarCodePorToken({ ...CONFIG, appId: "" }, CODE, f)).resolves.toEqual({
      ok: false,
      motivo: "config_ausente",
    });
    await expect(trocarCodePorToken({ ...CONFIG, appSecret: "" }, CODE, f)).resolves.toEqual({
      ok: false,
      motivo: "config_ausente",
    });
    expect(f).not.toHaveBeenCalled();
  });

  it("code vazio: codigo_invalido, sem chamar a Meta", async () => {
    const f = graph();
    await expect(trocarCodePorToken(CONFIG, "", f)).resolves.toEqual({
      ok: false,
      motivo: "codigo_invalido",
    });
    expect(f).not.toHaveBeenCalled();
  });

  it.each([
    [400, { error: { code: 100 } }, "codigo_invalido"],
    [400, { error: { code: 190 } }, "codigo_invalido"],
    [500, {}, "indisponivel"],
    [429, {}, "indisponivel"],
    [400, { error: { code: 4 } }, "indisponivel"],
    [400, { error: { code: 130429 } }, "indisponivel"],
  ] as const)("HTTP %i %j → %s", async (status, corpo, motivo) => {
    await expect(trocarCodePorToken(CONFIG, CODE, graph(resposta(status, corpo)))).resolves.toEqual(
      {
        ok: false,
        motivo,
      },
    );
  });

  it("rede caída: indisponivel", async () => {
    await expect(trocarCodePorToken(CONFIG, CODE, graph(new Error("timeout")))).resolves.toEqual({
      ok: false,
      motivo: "indisponivel",
    });
  });

  it("200 sem access_token: indisponivel", async () => {
    await expect(trocarCodePorToken(CONFIG, CODE, graph(resposta(200, {})))).resolves.toEqual({
      ok: false,
      motivo: "indisponivel",
    });
  });
});

describe("inscreverAppNoWaba", () => {
  it("success: inscrito; token só no cabeçalho, nunca na URL", async () => {
    const f = graph(resposta(200, { success: true }));
    await expect(inscreverAppNoWaba(CONFIG, WABA, BUSINESS_TOKEN, f)).resolves.toEqual({
      ok: true,
    });
    const [url, init] = f.mock.calls[0]!;
    expect(String(url)).toBe(`https://graph.facebook.com/v21.0/${WABA}/subscribed_apps`);
    expect(String(url)).not.toContain(BUSINESS_TOKEN);
    const i = init as RequestInit;
    expect(i.method).toBe("POST");
    expect((i.headers as Record<string, string>).Authorization).toBe(`Bearer ${BUSINESS_TOKEN}`);
  });

  it.each([
    ["waba inválido", "abc", BUSINESS_TOKEN],
    ["token vazio", WABA, ""],
  ])("%s: token_invalido, sem chamar a Meta", async (_, waba, token) => {
    const f = graph();
    await expect(inscreverAppNoWaba(CONFIG, waba, token, f)).resolves.toEqual({
      ok: false,
      motivo: "token_invalido",
    });
    expect(f).not.toHaveBeenCalled();
  });

  it.each([
    [403, { error: { code: 200 } }, "sem_permissao"],
    [403, { error: { code: 299 } }, "sem_permissao"],
    [400, { error: { code: 10 } }, "sem_permissao"],
    [401, { error: { code: 190 } }, "token_invalido"],
    [500, {}, "indisponivel"],
    [429, {}, "indisponivel"],
    [400, { error: { code: 4 } }, "indisponivel"],
    [400, { error: { code: 999 } }, "nao_inscrito"],
  ] as const)("HTTP %i %j → %s", async (status, corpo, motivo) => {
    await expect(
      inscreverAppNoWaba(CONFIG, WABA, BUSINESS_TOKEN, graph(resposta(status, corpo))),
    ).resolves.toEqual({ ok: false, motivo });
  });

  it("200 sem success: nao_inscrito (não confirma a inscrição)", async () => {
    await expect(
      inscreverAppNoWaba(CONFIG, WABA, BUSINESS_TOKEN, graph(resposta(200, { foo: 1 }))),
    ).resolves.toEqual({ ok: false, motivo: "nao_inscrito" });
  });
});

describe("registrarNumeroCloud (só Cloud API puro)", () => {
  it("success: registrado; body com messaging_product e pin", async () => {
    const f = graph(resposta(200, { success: true }));
    await expect(registrarNumeroCloud(CONFIG, PN, BUSINESS_TOKEN, "123456", f)).resolves.toEqual({
      ok: true,
    });
    const [url, init] = f.mock.calls[0]!;
    expect(String(url)).toBe(`https://graph.facebook.com/v21.0/${PN}/register`);
    expect(String(url)).not.toContain(BUSINESS_TOKEN);
    const corpo = JSON.parse(String((init as RequestInit).body));
    expect(corpo).toEqual({ messaging_product: "whatsapp", pin: "123456" });
  });

  it("pin fora do formato: registro_falhou, sem chamar a Meta", async () => {
    const f = graph();
    await expect(registrarNumeroCloud(CONFIG, PN, BUSINESS_TOKEN, "12", f)).resolves.toEqual({
      ok: false,
      motivo: "registro_falhou",
    });
    expect(f).not.toHaveBeenCalled();
  });

  it("phone_number_id inválido: token_invalido, sem chamar a Meta", async () => {
    const f = graph();
    await expect(
      registrarNumeroCloud(CONFIG, "pn-1", BUSINESS_TOKEN, "123456", f),
    ).resolves.toEqual({ ok: false, motivo: "token_invalido" });
    expect(f).not.toHaveBeenCalled();
  });

  it.each([
    [400, { error: { code: 133016 } }, "registro_falhou"],
    [403, { error: { code: 200 } }, "sem_permissao"],
    [500, {}, "indisponivel"],
  ] as const)("HTTP %i %j → %s", async (status, corpo, motivo) => {
    await expect(
      registrarNumeroCloud(CONFIG, PN, BUSINESS_TOKEN, "123456", graph(resposta(status, corpo))),
    ).resolves.toEqual({ ok: false, motivo });
  });
});

describe("graphBaseDaVersao e textos", () => {
  it("versão vazia ou ausente usa o padrão v21.0", () => {
    expect(graphBaseDaVersao(undefined)).toBe("https://graph.facebook.com/v21.0");
    expect(graphBaseDaVersao("")).toBe("https://graph.facebook.com/v21.0");
    expect(graphBaseDaVersao("  ")).toBe("https://graph.facebook.com/v21.0");
  });

  it("versão explícita monta a base", () => {
    expect(graphBaseDaVersao("v22.0")).toBe("https://graph.facebook.com/v22.0");
  });

  it("o erro para a tela traz o texto do motivo e nunca o token/secret", () => {
    for (const motivo of Object.keys(TEXTO_FALHA_ES) as Array<keyof typeof TEXTO_FALHA_ES>) {
      const e = new FalhaNoCadastroIncorporado(motivo);
      expect(e.message).toBe(TEXTO_FALHA_ES[motivo]);
      expect(e.message).not.toContain(BUSINESS_TOKEN);
      expect(e.message).not.toContain(CONFIG.appSecret);
    }
  });
});
