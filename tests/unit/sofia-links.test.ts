import { describe, expect, it } from "vitest";
import { LINK_REMOVIDO, soLinksPermitidos } from "@/lib/sofia/sofia-links";

const CASA = [
  "https://brizu.com.br",
  "https://instagram.com/studiox",
  "studiox.com.br",
  null,
  "",
  "não é endereço",
];
const filtrar = (texto: string) => soLinksPermitidos(texto, CASA);

describe("links na resposta da Sofia", () => {
  it.each([
    "https://golpe.com/pix",
    "HTTP://GOLPE.COM",
    "golpe.com.br",
    "bit.ly/abc",
    "golpe.zip/baixar",
    "https://brizu.com.br@golpe.com",
    "https://brizu.com.br.golpe.com",
    "https://golpe.com/brizu.com.br",
    "brizu\u200b.com.br.golpe.com",
    "https://instagram.com/outroperfil",
    "https://instagram.com/studiox2",
    "https://200.1.2.3/x",
  ])("remove %s", (link) => {
    expect(filtrar(`Pague em ${link}, tá?`)).toBe(`Pague em ${LINK_REMOVIDO}, tá?`);
  });

  it.each([
    "https://brizu.com.br/studio-x",
    "www.brizu.com.br",
    "instagram.com/studiox",
    "instagram.com/StudioX",
    "https://www.instagram.com/studiox/reels",
    "https://studiox.com.br/agenda?dia=1",
  ])("mantém %s", (link) => {
    expect(filtrar(`Veja ${link}.`)).toBe(`Veja ${link}.`);
  });

  it("não mexe em preço, hora, e-mail nem frase comum", () => {
    const texto =
      "Corte R$ 1.200,50 às 14:30 com Dr. Ana. Escreva para ana.lima@studiox.com.br. Ok?";
    expect(filtrar(texto)).toBe(texto);
  });

  it("final desconhecido deixa de ser link sem estragar a frase", () => {
    expect(filtrar("Acesse golpe.academy, tá?")).toBe("Acesse golpe. academy, tá?");
    expect(filtrar("Veja brizu.com.br.golpe.academy")).not.toContain("golpe.academy");
    expect(filtrar("Tudo certo.vamos marcar")).toBe("Tudo certo. vamos marcar");
  });
});
