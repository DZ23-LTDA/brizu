import { describe, expect, it } from "vitest";
import {
  avisoDaConversa,
  definirAvisoDeMidia,
  type AvisosDeMidia,
} from "@/components/admin/atendimento/avisos-de-midia";

const arquivo = (nome: string) => new File(["x"], nome, { type: "application/pdf" });
const aviso = (nome: string) => ({ fileName: nome, file: arquivo(nome) });

describe("avisos de mídia por conversa", () => {
  it("o aviso de uma conversa não aparece nem sobrescreve o de outra", () => {
    let mapa: AvisosDeMidia = {};
    mapa = definirAvisoDeMidia(mapa, "conv-a", aviso("a.pdf"));
    mapa = definirAvisoDeMidia(mapa, "conv-b", aviso("b.pdf"));
    expect(mapa["conv-a"]?.fileName).toBe("a.pdf");
    expect(mapa["conv-b"]?.fileName).toBe("b.pdf");
  });

  it("não muda o mapa recebido (a tela guarda o novo)", () => {
    const antes: AvisosDeMidia = {};
    const depois = definirAvisoDeMidia(antes, "conv-a", aviso("a.pdf"));
    expect(antes).toEqual({});
    expect(depois).not.toBe(antes);
  });

  it("null remove só o aviso daquela conversa", () => {
    let mapa = definirAvisoDeMidia({}, "conv-a", aviso("a.pdf"));
    mapa = definirAvisoDeMidia(mapa, "conv-b", aviso("b.pdf"));
    mapa = definirAvisoDeMidia(mapa, "conv-a", null);
    expect(mapa).not.toHaveProperty("conv-a");
    expect(mapa["conv-b"]?.fileName).toBe("b.pdf");
  });

  it("id herdado do protótipo (constructor, __proto__) não vira aviso", () => {
    const mapa: AvisosDeMidia = {};
    expect(avisoDaConversa(mapa, "constructor")).toBeNull();
    expect(avisoDaConversa(mapa, "__proto__")).toBeNull();
    expect(definirAvisoDeMidia(mapa, "constructor", null)).toBe(mapa);
  });

  it("remover o aviso de uma conversa sem aviso devolve o mesmo mapa", () => {
    const mapa: AvisosDeMidia = {};
    expect(definirAvisoDeMidia(mapa, "conv-a", null)).toBe(mapa);
  });
});
