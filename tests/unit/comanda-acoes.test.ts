import { describe, expect, it } from "vitest";

import { mensagemDoErro, mensagemDoMotivo } from "@/lib/financeiro/comanda-acoes";

// R28: as recusas das RPCs da tela de comandas viram frases em português; o
// erro cru do banco ("permission denied for table comandas") nunca chega à tela.

describe("mensagemDoMotivo", () => {
  it.each([
    ["comanda_nao_encontrada", "Esta comanda não foi encontrada. A lista foi atualizada."],
    ["comanda_nao_esta_aberta", "Esta comanda já não estava aberta. A lista foi atualizada."],
    ["item_nao_encontrado", "Este item já não estava na comanda. A lista foi atualizada."],
  ])("%s", (motivo, frase) => {
    expect(mensagemDoMotivo("cancelar", motivo)).toBe(frase);
  });

  it.each(["constructor", "__proto__", "toString", "hasOwnProperty"])(
    "motivo %j (do protótipo) cai na frase genérica, sempre texto",
    (motivo) => {
      const frase = mensagemDoMotivo("abrir", motivo);
      expect(typeof frase).toBe("string");
      expect(frase).toBe("Não foi possível abrir a comanda. Tente de novo.");
    },
  );

  it("motivo desconhecido ou vazio: a frase genérica da ação", () => {
    expect(mensagemDoMotivo("abrir", "qualquer_coisa")).toBe(
      "Não foi possível abrir a comanda. Tente de novo.",
    );
    expect(mensagemDoMotivo("remover_item", null)).toBe(
      "Não foi possível remover o item. Tente de novo.",
    );
  });
});

describe("mensagemDoErro", () => {
  it("42501: sem permissão para a ação nesta loja", () => {
    expect(mensagemDoErro("cancelar", { code: "42501", message: "forbidden" })).toBe(
      "Você não tem permissão para cancelar a comanda neste estabelecimento.",
    );
  });

  it.each(["abrir", "cancelar", "remover_item"] as const)(
    "%s em loja somente leitura (shop_is_read_only): diz que a loja está bloqueada, não 'sem permissão'",
    (acao) => {
      const frase = mensagemDoErro(acao, { code: "42501", message: "shop_is_read_only" });
      // o mesmo texto do modo de leitura do resto do painel, pelo tradutor único
      expect(frase).toBe(
        "O plano precisa ser regularizado pela dona. Até lá, só dá para encerrar o que já existe.",
      );
      expect(frase).not.toMatch(/permissão/);
    },
  );

  it("incluir item: 42501 e comanda que fechou nesse meio-tempo", () => {
    expect(
      mensagemDoErro("incluir_item", {
        code: "42501",
        message: "new row violates row-level security",
      }),
    ).toBe(
      "Não foi possível incluir o item: sem permissão neste estabelecimento ou o estabelecimento está em modo somente leitura.",
    );
    expect(mensagemDoErro("incluir_item", { code: "P0001", message: "comanda is not open" })).toBe(
      "Esta comanda já não estava aberta. A lista foi atualizada.",
    );
  });

  it("outro erro ou sem código: falha técnica, sem o texto do banco", () => {
    const frase = mensagemDoErro("abrir", {
      code: "08006",
      message: "permission denied for table comandas",
    });
    expect(frase).toBe(
      "Não foi possível abrir a comanda agora. Verifique a conexão e tente de novo.",
    );
    expect(frase).not.toMatch(/permission|denied/);
    expect(mensagemDoErro("remover_item", null)).toMatch(/^Não foi possível remover o item agora/);
  });
});
