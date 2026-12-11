import { describe, expect, it } from "vitest";

import {
  aplicarSugestao,
  chaveDoRascunho,
  definirRascunho,
  limparSeNaoMudou,
  textoDoRascunho,
  versaoDoRascunho,
} from "@/components/admin/atendimento/rascunhos";

const A = chaveDoRascunho("loja", "conv-a");
const B = chaveDoRascunho("loja", "conv-b");

describe("rascunhos do Atendimento, um por conversa", () => {
  it("a chave separa loja e conversa", () => {
    expect(A).toBe("loja:conv-a");
    expect(chaveDoRascunho("outra", "conv-a")).not.toBe(A);
  });

  it("cada conversa tem o seu texto; sem conversa aberta, vazio", () => {
    const r = definirRascunho(definirRascunho({}, A, "oi A"), B, "oi B");
    expect(textoDoRascunho(r, A)).toBe("oi A");
    expect(textoDoRascunho(r, B)).toBe("oi B");
    expect(textoDoRascunho(r, null)).toBe("");
  });

  it("toda mudança sobe a versão, inclusive apagar; repetir o mesmo texto não", () => {
    const r1 = definirRascunho({}, A, "oi");
    const r2 = definirRascunho(r1, A, "");
    expect(versaoDoRascunho(r1, A)).toBe(1);
    expect(versaoDoRascunho(r2, A)).toBe(2);
    expect(definirRascunho(r2, A, "")).toBe(r2);
  });

  it("depois do envio, apaga só se o rascunho não mudou desde o clique", () => {
    const r = definirRascunho({}, A, "enviado");
    const v = versaoDoRascunho(r, A);
    expect(textoDoRascunho(limparSeNaoMudou(r, A, v), A)).toBe("");
    const mudou = definirRascunho(r, A, "outro texto");
    expect(textoDoRascunho(limparSeNaoMudou(mudou, A, v), A)).toBe("outro texto");
    // nunca mexe em outra conversa
    const comB = definirRascunho(r, B, "de B");
    expect(textoDoRascunho(limparSeNaoMudou(comB, A, v), B)).toBe("de B");
  });

  it("envio que termina tarde não apaga um rascunho novo com o MESMO texto", () => {
    const r = definirRascunho({}, A, "segue o contrato");
    const v = versaoDoRascunho(r, A);
    // a pessoa apagou e escreveu de novo o mesmo texto: é outro rascunho
    const reescrito = definirRascunho(definirRascunho(r, A, ""), A, "segue o contrato");
    expect(textoDoRascunho(limparSeNaoMudou(reescrito, A, v), A)).toBe("segue o contrato");
  });

  it("sugestão entra só se o rascunho não mudou desde o pedido", () => {
    expect(textoDoRascunho(aplicarSugestao({}, A, "sugestão", 0), A)).toBe("sugestão");
    const r = definirRascunho({}, A, "antes");
    const v = versaoDoRascunho(r, A);
    expect(textoDoRascunho(aplicarSugestao(r, A, "sugestão", v), A)).toBe("sugestão");
    const digitado = definirRascunho(r, A, "digitei depois");
    expect(textoDoRascunho(aplicarSugestao(digitado, A, "sugestão", v), A)).toBe("digitei depois");
    // só na conversa pedida
    expect(textoDoRascunho(aplicarSugestao({}, A, "sugestão", 0), B)).toBe("");
  });

  it("digitou e apagou depois do pedido: a sugestão NÃO recria o rascunho", () => {
    const v = versaoDoRascunho({}, A);
    const apagado = definirRascunho(definirRascunho({}, A, "escrevi"), A, "");
    expect(textoDoRascunho(aplicarSugestao(apagado, A, "sugestão", v), A)).toBe("");
  });
});
