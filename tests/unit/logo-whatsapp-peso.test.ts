import { readFileSync, statSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * O ícone do WhatsApp aparece na primeira tela das páginas da loja e disputa a
 * banda com os scripts (G6 item 9). Ele é mostrado com no máximo 36 px (108 em
 * tela 3x): maior do que isso é peso jogado fora.
 */
const raiz = resolve(__dirname, "../..");
const arquivo = resolve(raiz, "public/brand/logos/whatsapp.webp");

describe("ícone do WhatsApp", () => {
  it("é o WebP de 108x108, leve", () => {
    const bytes = readFileSync(arquivo);
    expect(bytes.subarray(8, 12).toString("ascii")).toBe("WEBP");
    expect(statSync(arquivo).size).toBeLessThan(8 * 1024);
    // cabeçalho do WebP: VP8X guarda largura e altura menos 1; VP8L, em 14 bits
    const tipo = bytes.subarray(12, 16).toString("ascii");
    const medidas =
      tipo === "VP8X"
        ? [bytes.readUIntLE(24, 3) + 1, bytes.readUIntLE(27, 3) + 1]
        : tipo === "VP8L"
          ? [(bytes.readUInt32LE(21) & 0x3fff) + 1, ((bytes.readUInt32LE(21) >> 14) & 0x3fff) + 1]
          : [bytes.readUInt16LE(26) & 0x3fff, bytes.readUInt16LE(28) & 0x3fff];
    expect(medidas).toEqual([108, 108]);
    // fundo transparente: no VP8X, o bit 0x10 marca que há canal alfa
    expect(tipo === "VP8X" ? (bytes[20]! & 0x10) !== 0 : tipo === "VP8L").toBe(true);
  });

  it("é o arquivo que o componente usa", () => {
    const componente = readFileSync(resolve(raiz, "src/components/logo-marca.tsx"), "utf8");
    expect(componente).toContain('src: "/brand/logos/whatsapp.webp"');
  });
});
