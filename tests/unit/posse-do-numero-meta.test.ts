/**
 * Prova de posse do phone_number_id (B2, 20261124003122): a Graph API é simulada. NOT_VERIFIED contra a
 * Meta de verdade (entra na lista R046): o formato de /{waba}/phone_numbers e os códigos de erro seguem
 * a documentação da Graph API v21.0.
 */
import { describe, expect, it, vi } from "vitest";
import {
  ehNumeroDeOutraLoja,
  PosseDoNumeroNaoProvada,
  provarPosseDoNumeroMeta,
  TEXTO_SEM_POSSE,
} from "@/lib/atendimento/posse-do-numero-meta.server";

const TOKEN = "EAAB-token-da-loja-123";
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

const provar = (
  f: typeof fetch,
  extra: Partial<Parameters<typeof provarPosseDoNumeroMeta>[0]> = {},
) => provarPosseDoNumeroMeta({ phoneNumberId: PN, wabaId: WABA, accessToken: TOKEN, ...extra }, f);

describe("prova de posse do número na Graph API", () => {
  it("o número está no WABA do token: provado, com o número de exibição", async () => {
    const f = graph(
      resposta(200, {
        data: [{ id: "111111" }, { id: PN, display_phone_number: "+55 61 99999-0000" }],
      }),
    );
    await expect(provar(f)).resolves.toEqual({
      ok: true,
      wabaId: WABA,
      displayPhoneNumber: "+55 61 99999-0000",
    });
    const [url, init] = f.mock.calls[0]!;
    expect(String(url)).toBe(
      `https://graph.facebook.com/v21.0/${WABA}/phone_numbers?fields=id,display_phone_number&limit=100`,
    );
    // o token só no cabeçalho, nunca na URL
    expect(String(url)).not.toContain(TOKEN);
    expect((init as RequestInit).headers).toEqual({ Authorization: `Bearer ${TOKEN}` });
    expect((init as RequestInit).signal).toBeInstanceOf(AbortSignal);
  });

  it("segue a próxima página só na Graph API e tira o access_token da URL", async () => {
    const f = graph(
      resposta(200, {
        data: [{ id: "111111" }],
        paging: {
          next: `https://graph.facebook.com/v21.0/${WABA}/phone_numbers?after=X&access_token=${TOKEN}`,
        },
      }),
      resposta(200, { data: [{ id: PN }] }),
    );
    await expect(provar(f)).resolves.toMatchObject({ ok: true });
    expect(String(f.mock.calls[1]![0])).not.toContain("access_token");
    expect(String(f.mock.calls[1]![0])).toContain("after=X");
  });

  it("próxima página fora da Graph API não é seguida: indisponível (não derruba a posse)", async () => {
    const f = graph(
      resposta(200, { data: [{ id: "111111" }], paging: { next: "https://evil.example/x" } }),
    );
    await expect(provar(f)).resolves.toEqual({ ok: false, motivo: "indisponivel" });
    expect(f).toHaveBeenCalledTimes(1);
  });

  it("200 com corpo fora do formato: indisponível (não derruba a posse de ninguém)", async () => {
    const f = graph(new Response("<html>proxy</html>", { status: 200 }));
    await expect(provar(f)).resolves.toEqual({ ok: false, motivo: "indisponivel" });
  });

  it("parou no limite de páginas com mais por ler: indisponível, não 'não pertence'", async () => {
    const pagina = () =>
      resposta(200, {
        data: [{ id: "111111" }],
        paging: { next: `https://graph.facebook.com/v21.0/${WABA}/phone_numbers?after=X` },
      });
    const f = graph(pagina(), pagina(), pagina(), pagina(), pagina());
    await expect(provar(f)).resolves.toEqual({ ok: false, motivo: "indisponivel" });
    expect(f).toHaveBeenCalledTimes(5);
  });

  it("id com espaço em volta (linha antiga): dados incompletos, sem chamar a Meta", async () => {
    const f = graph(resposta(200, { data: [{ id: PN }] }));
    await expect(
      provarPosseDoNumeroMeta({ phoneNumberId: ` ${PN} `, wabaId: WABA, accessToken: "t" }, f),
    ).resolves.toEqual({ ok: false, motivo: "dados_incompletos" });
    expect(f).not.toHaveBeenCalled();
  });

  it("o número não está no WABA: não pertence", async () => {
    const f = graph(resposta(200, { data: [{ id: "111111" }] }));
    await expect(provar(f)).resolves.toEqual({ ok: false, motivo: "nao_pertence" });
  });

  it.each([
    [400, { error: { code: 100, error_subcode: 33 } }, "nao_pertence"],
    [400, { error: { code: 100 } }, "indisponivel"],
    [403, { error: { code: 200 } }, "sem_permissao"],
    [403, { error: { code: 299 } }, "sem_permissao"],
    [401, { error: { code: 190 } }, "token_invalido"],
    [401, {}, "indisponivel"],
    [400, { error: { code: 190 } }, "token_invalido"],
    [500, {}, "indisponivel"],
    [429, {}, "indisponivel"],
    [400, { error: { code: 4 } }, "indisponivel"],
    [400, { error: { code: 17 } }, "indisponivel"],
    [400, { error: { code: 613 } }, "indisponivel"],
    [400, { error: { code: 80008 } }, "indisponivel"],
    [400, { error: { code: 130429 } }, "indisponivel"],
    [400, { error: { code: 368 } }, "indisponivel"],
    [400, {}, "indisponivel"],
    [404, {}, "indisponivel"],
    [404, { error: { code: 803 } }, "nao_pertence"],
    [400, { error: { code: 803 } }, "nao_pertence"],
    [400, { error: { code: 10 } }, "sem_permissao"],
  ] as const)("HTTP %i %j: %s", async (status, corpo, motivo) => {
    await expect(provar(graph(resposta(status, corpo)))).resolves.toEqual({ ok: false, motivo });
  });

  it("rede caída ou prazo estourado: indisponível (nada se conclui)", async () => {
    await expect(provar(graph(new Error("timeout")))).resolves.toEqual({
      ok: false,
      motivo: "indisponivel",
    });
  });

  it.each([
    ["sem WABA", { wabaId: "" }],
    ["sem token", { accessToken: null }],
    ["id com letras", { phoneNumberId: "pn-1" }],
    ["WABA com barra", { wabaId: "123456/../x" }],
  ])("%s: dados incompletos, sem chamar a Meta", async (_, extra) => {
    const f = graph();
    await expect(provar(f, extra)).resolves.toEqual({ ok: false, motivo: "dados_incompletos" });
    expect(f).not.toHaveBeenCalled();
  });

  it("o erro para a tela traz o texto do motivo e nunca o token", () => {
    for (const motivo of Object.keys(TEXTO_SEM_POSSE) as Array<keyof typeof TEXTO_SEM_POSSE>) {
      const e = new PosseDoNumeroNaoProvada(motivo);
      expect(e.message).toBe(TEXTO_SEM_POSSE[motivo]);
      expect(e.message).not.toContain(TOKEN);
    }
  });

  it("só a violação do índice do número conta como número de outra loja", () => {
    expect(
      ehNumeroDeOutraLoja({
        code: "23505",
        message:
          'duplicate key value violates unique constraint "integration_providers_whatsapp_phone_number_id_unico"',
      }),
    ).toBe(true);
    expect(ehNumeroDeOutraLoja({ code: "23505", message: "outra chave" })).toBe(false);
    expect(ehNumeroDeOutraLoja(null)).toBe(false);
  });
});
