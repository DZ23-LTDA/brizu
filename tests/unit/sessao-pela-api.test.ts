/**
 * Login dos e2e pela API (tests/e2e/support/sessao-pela-api.ts): a chave do
 * localStorage segue a regra do supabase-js, o pedido vai ao Auth com a senha no
 * corpo (fora do navegador) e nenhuma falha devolve a senha.
 */
import { describe, expect, it, vi } from "vitest";

import {
  chaveDaSessao,
  nomeDaLoja,
  rotuloDoContexto,
  sessaoPelaApi,
  type SessaoSupabase,
  valorDaSessao,
} from "../e2e/support/sessao-pela-api";

const SENHA = "a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6";

function resposta(status: number, corpo: unknown) {
  return new Response(JSON.stringify(corpo), {
    status,
    headers: { "content-type": "application/json" },
  });
}

describe("chave da sessão no localStorage", () => {
  it("segue a regra do supabase-js: sb-<primeiro rótulo do host>-auth-token", () => {
    expect(chaveDaSessao("http://localhost:8100")).toBe("sb-localhost-auth-token");
    expect(chaveDaSessao("http://127.0.0.1:54321")).toBe("sb-127-auth-token");
    expect(chaveDaSessao("https://abcdefgh.supabase.co")).toBe("sb-abcdefgh-auth-token");
  });
});

describe("sessaoPelaApi", () => {
  it("pede ao Auth com a senha no corpo e a chave pública no cabeçalho", async () => {
    const buscar = vi.fn(async () =>
      resposta(200, {
        access_token: "acesso",
        refresh_token: "renovar",
        token_type: "bearer",
        expires_in: 3600,
        user: { id: "u1" },
      }),
    );
    const sessao = await sessaoPelaApi("dona@teste.invalid", SENHA, {
      url: "http://localhost:8100/",
      chave: "chave-publica",
      fetch: buscar as unknown as typeof fetch,
    });
    expect(buscar).toHaveBeenCalledTimes(1);
    const [url, pedido] = buscar.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("http://localhost:8100/auth/v1/token?grant_type=password");
    expect(pedido.method).toBe("POST");
    expect((pedido.headers as Record<string, string>).apikey).toBe("chave-publica");
    expect(JSON.parse(String(pedido.body))).toEqual({
      email: "dona@teste.invalid",
      password: SENHA,
    });
    expect(sessao.access_token).toBe("acesso");
    // o Auth antigo não manda expires_at: ele é calculado a partir de expires_in
    expect(sessao.expires_at).toBeGreaterThan(Math.round(Date.now() / 1000));
    expect(JSON.parse(valorDaSessao(sessao)).refresh_token).toBe("renovar");
  });

  it("credencial recusada: erro com status e código, sem a senha", async () => {
    const buscar = vi.fn(async () =>
      resposta(400, { error_code: "invalid_credentials", msg: "Invalid login credentials" }),
    );
    const erro = await sessaoPelaApi("dona@teste.invalid", SENHA, {
      url: "http://localhost:8100",
      chave: "c",
      fetch: buscar as unknown as typeof fetch,
    }).catch((e: Error) => e);
    expect(erro).toBeInstanceOf(Error);
    expect((erro as Error).message).toContain("400 invalid_credentials");
    expect(`${(erro as Error).message}${(erro as Error).stack}`).not.toContain(SENHA);
  });

  it("rede caída: erro novo, sem o pedido (que traz a senha)", async () => {
    const buscar = vi.fn(async () => {
      throw new TypeError(`fetch failed: ${SENHA}`);
    });
    const erro = await sessaoPelaApi("dona@teste.invalid", SENHA, {
      url: "http://localhost:8100",
      chave: "c",
      fetch: buscar as unknown as typeof fetch,
    }).catch((e: Error) => e);
    expect((erro as Error).message).toContain("não chegou ao Auth");
    expect(`${(erro as Error).message}${(erro as Error).stack}`).not.toContain(SENHA);
    expect((erro as Error).cause).toBeUndefined();
  });
});

describe("rótulo do contexto ativo (o mesmo que o app monta)", () => {
  it("monta o rótulo da chave e do nome da loja", () => {
    const loja = "ab300020-6a7c-4a2f-acf5-b3ae998fd54d";
    expect(rotuloDoContexto(`admin:owner:${loja}`, "Studio X")).toBe("Studio X (Dono)");
    expect(rotuloDoContexto(`admin:reception:${loja}`, "Studio X")).toBe("Studio X (Recepção)");
    expect(rotuloDoContexto(`professional:professional:${loja}`, "Studio X")).toBe(
      "Studio X (Profissional)",
    );
    expect(rotuloDoContexto(`customer:customer:${loja}`, "Studio X")).toBe("Studio X (Cliente)");
    expect(rotuloDoContexto("customer:customer:-", null)).toBe("Minha conta");
  });

  it("sem chave, papel estranho ou loja sem nome: não monta (o login falha alto)", () => {
    expect(rotuloDoContexto(null, "Studio X")).toBeNull();
    expect(rotuloDoContexto("admin:inventado:x", "Studio X")).toBeNull();
    expect(rotuloDoContexto("admin:owner:x", null)).toBeNull();
  });

  it("o contexto pedido é conferido contra o rótulo: dono não passa como cliente", () => {
    expect(/\(dono\)/i.test(rotuloDoContexto("admin:owner:x", "Loja") ?? "")).toBe(true);
    expect(/\(dono\)/i.test(rotuloDoContexto("customer:customer:-", null) ?? "")).toBe(false);
  });
});

describe("nomeDaLoja", () => {
  const sessao = { access_token: "acesso" } as SessaoSupabase;
  const loja = "ab300020-6a7c-4a2f-acf5-b3ae998fd54d";

  it("lê o nome com a sessão de quem entrou", async () => {
    const buscar = vi.fn(async () => resposta(200, [{ name: "Studio X" }]));
    const nome = await nomeDaLoja(loja, sessao, {
      url: "http://localhost:8100",
      chave: "c",
      fetch: buscar as unknown as typeof fetch,
    });
    expect(nome).toBe("Studio X");
    const [url, pedido] = buscar.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(`http://localhost:8100/rest/v1/shops?id=eq.${loja}&select=name`);
    expect((pedido.headers as Record<string, string>).authorization).toBe("Bearer acesso");
  });

  it("id estranho não vai para a URL; erro ou vazio dá null", async () => {
    const buscar = vi.fn(async () => resposta(200, []));
    const opcoes = { url: "http://x", chave: "c", fetch: buscar as unknown as typeof fetch };
    expect(await nomeDaLoja("x&select=*", sessao, opcoes)).toBeNull();
    expect(buscar).not.toHaveBeenCalled();
    expect(await nomeDaLoja(loja, sessao, opcoes)).toBeNull();
  });
});
