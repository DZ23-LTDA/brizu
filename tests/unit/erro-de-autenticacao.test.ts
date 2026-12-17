import { describe, expect, it } from "vitest";

import { mensagemDeErroDeAuth } from "@/lib/conta/erro-de-autenticacao";

const GENERICA = "Não foi possível autenticar agora. Confira os dados e a conexão e tente de novo.";

describe("mensagem de erro do login", () => {
  it("traduz pelo código", () => {
    expect(mensagemDeErroDeAuth({ code: "invalid_credentials" })).toBe(
      "E-mail ou senha incorretos.",
    );
  });

  it("nunca repassa o texto em inglês de um erro sem tradução", () => {
    const erro = { code: "unexpected_failure", message: "Database error saving new user" };
    expect(mensagemDeErroDeAuth(erro)).toBe(GENERICA);
    expect(mensagemDeErroDeAuth({})).toBe(GENERICA);
    expect(mensagemDeErroDeAuth({ code: "toString" })).toBe(GENERICA);
  });
});
