import { describe, expect, it } from "vitest";

import {
  apresentarMembro,
  mascararEmail,
  normalizarPessoa,
  pessoaIdentificavel,
} from "@/lib/loja/membros-de-acesso";

describe("mascararEmail", () => {
  it("deixa reconhecer sem mostrar o endereço inteiro", () => {
    expect(mascararEmail("maria.silva@gmail.com")).toBe("m***@g***.com");
    expect(mascararEmail("ana@empresa.com.br")).toBe("a***@e***.br");
  });
  it("entrada sem cara de e-mail não vaza nada", () => {
    expect(mascararEmail("sem-arroba")).toBe("e-mail não informado");
    expect(mascararEmail("")).toBe("e-mail não informado");
  });
});

describe("normalizarPessoa", () => {
  it("o e-mail inventado do login por WhatsApp vira telefone, nunca aparece como e-mail", () => {
    expect(
      normalizarPessoa({ nome: null, email: "wa_5561999990000@dz23.local", telefone: null }),
    ).toEqual({
      nome: null,
      email: null,
      telefone: "5561999990000",
    });
  });
});

describe("pessoaIdentificavel", () => {
  it("só com nome, e-mail ou telefone dá para dizer quem é", () => {
    expect(pessoaIdentificavel(null)).toBe(false);
    expect(pessoaIdentificavel({ nome: " ", email: "", telefone: null })).toBe(false);
    expect(pessoaIdentificavel({ nome: null, email: "a@b.com", telefone: null })).toBe(true);
    expect(pessoaIdentificavel({ nome: null, email: null, telefone: "5561" })).toBe(true);
  });
});

describe("apresentarMembro", () => {
  it("com nome: o nome em cima e o contato de verdade embaixo", () => {
    expect(apresentarMembro({ nome: "Ana Souza", email: "ana@x.com", telefone: null })).toEqual({
      titulo: "Ana Souza",
      contato: "ana@x.com",
      iniciais: "AN",
    });
  });
  it("sem nome: e-mail mascarado e o motivo dito", () => {
    const m = apresentarMembro({ nome: "  ", email: "maria@gmail.com", telefone: null });
    expect(m.titulo).toBe("m***@g***.com");
    expect(m.contato).toContain("Nome não informado");
  });
  it("sem nome e sem e-mail: telefone só pelo final", () => {
    const m = apresentarMembro({ nome: null, email: null, telefone: "5561999990000" });
    expect(m.titulo).toBe("Telefone final 0000");
  });
  it("string vazia não conta como contato nem vira iniciais de telefone", () => {
    expect(apresentarMembro({ nome: "Ana", email: null, telefone: "" }).contato).toBe(
      "Sem contato cadastrado",
    );
    expect(apresentarMembro({ nome: null, email: null, telefone: "5561" }).iniciais).toBe("#");
  });
  it("leitura que falhou diz outra coisa que falta de permissão", () => {
    expect(apresentarMembro(null, "falhou").contato).toContain("Não foi possível carregar");
  });
  it("servidor não deixou ler: não inventa nome e diz por quê", () => {
    const m = apresentarMembro(null);
    expect(m.titulo).toBe("Pessoa sem nome visível");
    expect(m.contato).toContain("Só quem administra");
    expect(m.titulo).not.toContain("sem nome)");
  });
});
