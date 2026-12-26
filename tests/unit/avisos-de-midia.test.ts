import { describe, expect, it } from "vitest";
import {
  avisoDaConversa,
  definirAvisoDeMidia,
  LIMITE_DE_AVISOS,
  tocarAvisoDeMidia,
  type AvisosDeMidia,
} from "@/components/admin/atendimento/avisos-de-midia";

const arquivo = (nome: string) => new File(["x"], nome, { type: "application/pdf" });
const aviso = (nome: string) => ({ fileName: nome, file: arquivo(nome) });
const vazio: AvisosDeMidia = new Map();

describe("avisos de mídia por conversa", () => {
  it("o aviso de uma conversa não aparece nem sobrescreve o de outra", () => {
    let mapa = definirAvisoDeMidia(vazio, "conv-a", aviso("a.pdf"));
    mapa = definirAvisoDeMidia(mapa, "conv-b", aviso("b.pdf"));
    expect(avisoDaConversa(mapa, "conv-a")?.fileName).toBe("a.pdf");
    expect(avisoDaConversa(mapa, "conv-b")?.fileName).toBe("b.pdf");
  });

  it("não muda o mapa recebido (a tela guarda o novo)", () => {
    const depois = definirAvisoDeMidia(vazio, "conv-a", aviso("a.pdf"));
    expect(vazio.size).toBe(0);
    expect(depois).not.toBe(vazio);
  });

  it("null remove só o aviso daquela conversa", () => {
    let mapa = definirAvisoDeMidia(vazio, "conv-a", aviso("a.pdf"));
    mapa = definirAvisoDeMidia(mapa, "conv-b", aviso("b.pdf"));
    mapa = definirAvisoDeMidia(mapa, "conv-a", null);
    expect(avisoDaConversa(mapa, "conv-a")).toBeNull();
    expect(avisoDaConversa(mapa, "conv-b")?.fileName).toBe("b.pdf");
  });

  it("remover o aviso de uma conversa sem aviso devolve o mesmo mapa", () => {
    expect(definirAvisoDeMidia(vazio, "conv-a", null)).toBe(vazio);
  });

  it("com 11 conversas com aviso, ficam 10 (o teto) e sai a que recebeu aviso há mais tempo", () => {
    let mapa: AvisosDeMidia = vazio;
    for (let i = 1; i <= 11; i++) {
      mapa = definirAvisoDeMidia(mapa, `conv-${i}`, aviso(`${i}.pdf`));
    }
    expect(LIMITE_DE_AVISOS).toBe(10);
    expect(mapa.size).toBe(10);
    expect(avisoDaConversa(mapa, "conv-1")).toBeNull();
    expect(avisoDaConversa(mapa, "conv-11")?.fileName).toBe("11.pdf");
  });

  it("conversa que recebe aviso de novo vai para o fim: não é a primeira a sair", () => {
    let mapa: AvisosDeMidia = vazio;
    for (let i = 1; i <= LIMITE_DE_AVISOS; i++) {
      mapa = definirAvisoDeMidia(mapa, `conv-${i}`, aviso(`${i}.pdf`));
    }
    // a conv-1 (a mais antiga) ganha um aviso novo: passa a ser a mais recente
    mapa = definirAvisoDeMidia(mapa, "conv-1", aviso("1-de-novo.pdf"));
    mapa = definirAvisoDeMidia(mapa, "conv-11", aviso("11.pdf"));
    expect(avisoDaConversa(mapa, "conv-1")?.fileName).toBe("1-de-novo.pdf");
    expect(avisoDaConversa(mapa, "conv-2")).toBeNull();
  });

  it("conversa aberta com aviso (tocar) não é a primeira a sair, mesmo que o aviso seja antigo", () => {
    let mapa: AvisosDeMidia = vazio;
    for (let i = 1; i <= LIMITE_DE_AVISOS; i++) {
      mapa = definirAvisoDeMidia(mapa, `conv-${i}`, aviso(`${i}.pdf`));
    }
    // a pessoa abre a conv-1 (aviso mais antigo) e só a consulta
    mapa = tocarAvisoDeMidia(mapa, "conv-1");
    mapa = definirAvisoDeMidia(mapa, "conv-11", aviso("11.pdf"));
    expect(avisoDaConversa(mapa, "conv-1")?.fileName).toBe("1.pdf");
    expect(avisoDaConversa(mapa, "conv-2")).toBeNull();
  });

  it("tocar uma conversa sem aviso devolve o mesmo mapa", () => {
    expect(tocarAvisoDeMidia(vazio, "conv-a")).toBe(vazio);
  });

  it("tocar a conversa que já é a mais recente devolve o mesmo mapa (sem re-render à toa)", () => {
    let mapa = definirAvisoDeMidia(vazio, "conv-a", aviso("a.pdf"));
    mapa = definirAvisoDeMidia(mapa, "conv-b", aviso("b.pdf"));
    expect(tocarAvisoDeMidia(mapa, "conv-b")).toBe(mapa);
  });

  it("ids numéricos ou do protótipo não quebram a ordem nem viram aviso", () => {
    let mapa: AvisosDeMidia = vazio;
    for (const id of ["12", "3", "constructor", "__proto__"]) {
      mapa = definirAvisoDeMidia(mapa, id, aviso(`${id}.pdf`));
    }
    expect([...mapa.keys()]).toEqual(["12", "3", "constructor", "__proto__"]);
    expect(avisoDaConversa(vazio, "constructor")).toBeNull();
    expect(avisoDaConversa(vazio, "__proto__")).toBeNull();
  });
});
