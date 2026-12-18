import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

/*
 * Alvo de toque de 44 px nos dois pontos que a V2 (retrato das páginas
 * públicas, 2026-12-09) achou abaixo disso no celular: os botões do aviso de
 * cookies (38 px) e o nome da loja na busca (30 px). Com mouse nada muda: as
 * classes só valem em `any-pointer: coarse` (mesma regra de 3782b5a).
 */
const RAIZ = join(__dirname, "..", "..");
const fonte = (arquivo: string) => readFileSync(join(RAIZ, arquivo), "utf8");

describe("alvo de toque: aviso de cookies e nome da loja na busca", () => {
  it("os dois botões do aviso de cookies usam a área de toque invisível", () => {
    const texto = fonte("src/components/public/aviso-cookies.tsx");
    expect(texto).toContain('import { ALVO_TOQUE_RELATIVO } from "@/lib/ui/alvo-toque";');
    // cada botão, pela escolha que ele grava (o rótulo também aparece em comentários)
    for (const escolha of ['escolher("recusado")', 'escolher("aceito")']) {
      const i = texto.indexOf(escolha);
      expect(i, escolha).toBeGreaterThan(-1);
      const botao = texto.slice(texto.lastIndexOf("<button", i), texto.indexOf(">", i));
      expect(botao, escolha).toContain("${ALVO_TOQUE_RELATIVO}");
    }
  });

  it("o nome da loja na busca ganha respiro só em tela de toque, sem o corte no título", () => {
    const texto = fonte("src/components/catalog/barber-catalog.tsx");
    const i = texto.indexOf("href={`/${profile.slug}`}");
    expect(i).toBeGreaterThan(-1);
    const link = texto.slice(i, texto.indexOf(">", i));
    // 30 px de texto + 8 px em cima e embaixo = 46 px no toque; com mouse, igual
    // w-fit: a área clicável continua do tamanho do texto, não da linha inteira
    // min-w-11: nome curto ("Zé") também tem 44 px de largura no toque
    for (const c of [
      "block",
      "w-fit",
      "max-w-full",
      "truncate",
      "any-pointer-coarse:min-w-11",
      "any-pointer-coarse:py-2",
    ])
      expect(link, c).toContain(c);
    // o truncate saiu do <h2>: lá ele cortaria a área de toque
    const h2 = /<h2 className="([^"]*)"/.exec(texto.slice(texto.lastIndexOf("<h2", i), i))?.[1];
    expect(h2).toBeDefined();
    expect(h2).not.toMatch(/\btruncate\b/);
  });
});
