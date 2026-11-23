import { describe, expect, it } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";

const repoRoot = process.cwd();

const ignoredDirectories = new Set([".git", "node_modules", ".output", "dist", "coverage"]);

function dockerfiles(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) return ignoredDirectories.has(entry.name) ? [] : dockerfiles(path);
    // `relative` usa o separador do sistema: "\" no Windows, "/" no Linux.
    // O contrato compara com caminhos POSIX, entao normalizo aqui -- sem isso
    // o teste passa no runner (Linux) e falha na maquina de quem desenvolve.
    return entry.name === "Dockerfile" ? [relative(repoRoot, path).replace(/\\/g, "/")] : [];
  });
}

describe("OCI provenance labels", () => {
  it("keeps every tracked Barber container Dockerfile tied to an explicit source commit", () => {
    const files = dockerfiles(repoRoot).sort();
    expect(files).toEqual([
      "Dockerfile",
      "services/document-gateway/Dockerfile",
      "services/speech-gateway/Dockerfile",
    ]);

    for (const file of files) {
      const source = readFileSync(join(repoRoot, file), "utf8");
      expect(source).toMatch(/^ARG SOURCE_COMMIT$/m);
      expect(source).toMatch(/org\.opencontainers\.image\.revision=\$\{SOURCE_COMMIT\}/);
      expect(source).toMatch(/org\.opencontainers\.image\.version=\$\{SOURCE_COMMIT\}/);
      expect(source.indexOf("ARG SOURCE_COMMIT")).toBeLessThan(
        source.indexOf("org.opencontainers.image.revision"),
      );
    }
  });
});
