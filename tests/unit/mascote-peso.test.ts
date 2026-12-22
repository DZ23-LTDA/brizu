import { readdirSync, statSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

// A mascote é enfeite do botão de suporte: o que ela pesa é combinado, arquivo por arquivo.
// Arquivo novo em public/sofia, ou arquivo mais pesado que o teto, reprova aqui.
const PASTA = resolve(__dirname, "../../public/sofia");
const KB = 1024;

/** Teto de cada arquivo, em bytes. A imagem aparece em toda página pública; o clipe, sob demanda. */
const TETOS: Record<string, number> = {
  "parada.webp": 20 * KB,
  "acenando.webm": 120 * KB,
};
/** Teto da pasta inteira. */
const TETO_DA_PASTA = 140 * KB;

const arquivos = readdirSync(PASTA).sort();
const peso = (nome: string) => statSync(resolve(PASTA, nome)).size;

describe("peso da mascote Sofia", () => {
  it("a pasta só tem os arquivos combinados", () => {
    expect(arquivos).toEqual(Object.keys(TETOS).sort());
  });

  it.each(Object.entries(TETOS))("%s não passa do teto", (nome, teto) => {
    expect(peso(nome)).toBeLessThanOrEqual(teto);
  });

  it("a pasta inteira não passa do teto", () => {
    const total = arquivos.reduce((soma, nome) => soma + peso(nome), 0);
    expect(total).toBeLessThanOrEqual(TETO_DA_PASTA);
  });
});
