/** "Não é nota fiscal." mora numa constante só (R66). */
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const arquivos = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory()
      ? arquivos(join(dir, e.name))
      : /\.tsx?$/.test(e.name)
        ? [join(dir, e.name)]
        : [],
  );

describe("frase de documento não fiscal", () => {
  it("nenhum arquivo do app repete a frase fora da constante", () => {
    const copias = arquivos("src")
      .filter((a) => /não é nota fiscal/i.test(readFileSync(a, "utf8")))
      .map((a) => a.replaceAll("\\", "/"));
    expect(copias).toEqual(["src/lib/comum/nota-fiscal.ts"]);
  });
});
