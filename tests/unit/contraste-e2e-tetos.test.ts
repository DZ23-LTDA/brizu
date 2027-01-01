import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

/**
 * Cada passo de e2e do job contraste-e2e tem teto próprio, para que estourar o
 * tempo aponte o passo culpado. Isso só funciona se o teto do job comportar a
 * soma dos tetos dos passos mais a instalação, o build e o upload (sem teto
 * próprio): senão o job morre antes e o teto do passo nunca dispara.
 */
const CI = readFileSync(".github/workflows/ci.yml", "utf8");
/** Folga mínima (min) para os passos sem teto: instalação, Chromium, build e upload. */
const FOLGA_DOS_PASSOS_SEM_TETO = 10;

function blocoDoJob(nome: string) {
  const inicio = CI.indexOf(`\n  ${nome}:\n`);
  expect(inicio, `job ${nome}`).toBeGreaterThan(0);
  const resto = CI.slice(inicio + 1);
  const proximo = resto.slice(1).search(/\n {2}[a-z][\w-]*:\n/);
  return proximo < 0 ? resto : resto.slice(0, proximo + 1);
}

describe("tetos de tempo do contraste-e2e", () => {
  it("o teto do job comporta a soma dos tetos dos passos e a folga", () => {
    const job = blocoDoJob("contraste-e2e");
    const doJob = /^ {4}timeout-minutes: (\d+)$/m.exec(job);
    expect(doJob, "teto do job").not.toBeNull();
    const dosPassos = [...job.matchAll(/^ {8}timeout-minutes: (\d+)$/gm)].map((m) => Number(m[1]));
    // os passos com teto hoje: subir o app, contraste, privacidade, axe, CSS e rotas sob demanda
    expect(dosPassos.length).toBeGreaterThanOrEqual(6);
    const soma = dosPassos.reduce((a, b) => a + b, 0);
    expect(Number(doJob![1])).toBeGreaterThanOrEqual(soma + FOLGA_DOS_PASSOS_SEM_TETO);
  });
});
