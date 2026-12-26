/**
 * A matriz exata das capturas da homologação (scripts/e2e/capturas-esperadas.json),
 * que o executor usa para recusar artefato incompleto, é a mesma dos specs: cada
 * chamada de captura (tela, estado) de tests/e2e/homologacao-capturas.spec.ts (15a),
 * de tests/e2e/homologacao-experiencia.spec.ts (D8) e de
 * tests/e2e/homologacao-papeis.spec.ts (PH10) e de tests/e2e/homologacao-publicas.spec.ts
 * (PUB, as páginas públicas) está na lista, e só elas; as marcadas
 * soCelular são exatamente as que ficam dentro de um `if (l.celular) {`.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const RAIZ = join(__dirname, "..", "..");
const matriz = JSON.parse(
  readFileSync(join(RAIZ, "scripts", "e2e", "capturas-esperadas.json"), "utf8"),
) as Record<"15a" | "D8" | "PH10" | "PUB", Array<{ captura: string; soCelular?: boolean }>>;
const SPECS = {
  "15a": "tests/e2e/homologacao-capturas.spec.ts",
  D8: "tests/e2e/homologacao-experiencia.spec.ts",
  PH10: "tests/e2e/homologacao-papeis.spec.ts",
  PUB: "tests/e2e/homologacao-publicas.spec.ts",
} as const;
const CHAMADA = /capturar(?:D8|PH10)?\(\s*page,\s*l,\s*tema,\s*"([a-z0-9-]+)",\s*"([a-z0-9-]+)"/g;

/** A posição está dentro do bloco de um `if (l.celular) {` (chaves contadas)? */
function dentroDoCelular(texto: string, posicao: number): boolean {
  const inicio = texto.lastIndexOf("if (l.celular) {", posicao);
  if (inicio < 0) return false;
  let abertas = 0;
  for (let i = texto.indexOf("{", inicio); i < posicao; i++) {
    if (texto[i] === "{") abertas++;
    if (texto[i] === "}") abertas--;
    if (abertas === 0) return false;
  }
  return abertas > 0;
}

describe("capturas da homologação: a matriz esperada é a dos specs", () => {
  for (const spec of ["15a", "D8", "PH10", "PUB"] as const) {
    it(`${spec}: as mesmas capturas, e só no celular as marcadas soCelular`, () => {
      const texto = readFileSync(join(RAIZ, SPECS[spec]), "utf8");
      const chamadas = [...texto.matchAll(CHAMADA)].map((m) => ({
        captura: `${m[1]}--${m[2]}`,
        soCelular: dentroDoCelular(texto, m.index!),
      }));
      const esperadas = matriz[spec].map((e) => ({
        captura: e.captura,
        soCelular: e.soCelular === true,
      }));
      const ordenar = (l: typeof esperadas) =>
        [...l].sort((a, b) => a.captura.localeCompare(b.captura));
      expect(ordenar(chamadas)).toEqual(ordenar(esperadas));
    });
  }

  it("todo spec de captura (homologacao-*.spec.ts) tem a sua matriz", () => {
    const specs = readdirSync(join(RAIZ, "tests", "e2e"))
      .filter((n) => /^homologacao-.*\.spec\.ts$/.test(n))
      .map((n) => `tests/e2e/${n}`)
      .sort();
    expect(specs).toEqual(Object.values(SPECS).sort());
    expect(
      Object.keys(matriz)
        .filter((k) => k !== "comentario")
        .sort(),
    ).toEqual(Object.keys(SPECS).sort());
  });

  it("sem repetição entre os specs (uma captura sobrescreveria a outra)", () => {
    const todas = [...matriz["15a"], ...matriz.D8, ...matriz.PH10, ...matriz.PUB].map(
      (e) => e.captura,
    );
    expect(new Set(todas).size).toBe(todas.length);
  });
});
