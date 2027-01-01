import { readdirSync, statSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

import { POSES_COM_CLIPE } from "@/lib/ui/mascote-estados";

// A mascote é enfeite do botão de suporte: o que ela pesa é combinado, arquivo por arquivo.
// Arquivo novo em public/sofia, ou arquivo mais pesado que o teto, reprova aqui.
const PASTA = resolve(__dirname, "../../public/sofia");
const KB = 1024;

/** A imagem aparece em toda página pública; cada clipe só é pedido quando a pose acontece. */
const TETO_DA_IMAGEM = 20 * KB;
const TETO_DO_CLIPE = 120 * KB;
const TETOS: Record<string, number> = {
  "parada.webp": TETO_DA_IMAGEM,
  ...Object.fromEntries(POSES_COM_CLIPE.map((pose) => [`${pose}.webm`, TETO_DO_CLIPE])),
};
/** Teto da pasta inteira: a imagem e os três clipes. */
const TETO_DA_PASTA = TETO_DA_IMAGEM + POSES_COM_CLIPE.length * TETO_DO_CLIPE;

const arquivos = readdirSync(PASTA).sort();
const peso = (nome: string) => statSync(resolve(PASTA, nome)).size;

describe("peso da mascote Sofia", () => {
  it("a pasta tem a imagem e um clipe por pose, nada além", () => {
    expect(arquivos).toEqual(Object.keys(TETOS).sort());
  });

  it.each(Object.entries(TETOS))("%s não passa do teto", (nome, teto) => {
    expect(peso(nome)).toBeLessThanOrEqual(teto);
  });

  it("a pasta inteira não passa do teto", () => {
    const total = arquivos.reduce((soma, nome) => soma + peso(nome), 0);
    expect(TETO_DA_PASTA).toBe(380 * KB);
    expect(total).toBeLessThanOrEqual(TETO_DA_PASTA);
  });
});
