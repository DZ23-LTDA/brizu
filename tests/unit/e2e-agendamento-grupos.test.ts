import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

/**
 * O e2e do agendamento roda no CI em três grupos paralelos (matriz do job
 * e2e-agendamento-axe), cada um com o seu banco descartável. O trecho comum (os
 * specs da reserva e as conferências no banco) roda em todos; cada spec longo
 * pertence a UM grupo. Um spec novo sem grupo rodaria nos dois, e um spec
 * esquecido fora de todos sumiria do CI sem aviso: este teste barra os dois casos.
 */
const ROTEIRO = readFileSync("scripts/e2e/agendamento-banco-local.sh", "utf8");
const CI = readFileSync(".github/workflows/ci.yml", "utf8");

const FIM_DO_COMUM = 'echo "e2e do agendamento ok:';
const PORTAO_DA_MIDIA = "if ! no_grupo 2; then";

function specsDe(trecho: string) {
  return trecho
    .split("\n")
    .filter((l) => /\$PW test tests\/e2e\/[\w-]+\.spec\.ts/.test(l))
    .map((l) => ({
      grupo: /^\s*no_grupo ([123]) && \$PW test/.exec(l)?.[1] ?? null,
      spec: /tests\/e2e\/([\w-]+)\.spec\.ts/.exec(l)![1]!,
    }));
}

function blocoDoJob(nome: string) {
  const inicio = CI.indexOf(`\n  ${nome}:\n`);
  expect(inicio, `job ${nome}`).toBeGreaterThan(0);
  const resto = CI.slice(inicio + 1);
  const proximo = resto.slice(1).search(/\n {2}[a-z][\w-]*:\n/);
  return proximo < 0 ? resto : resto.slice(0, proximo + 1);
}

describe("e2e do agendamento em três grupos", () => {
  it("o trecho comum roda em todos os grupos: nenhum spec dele tem grupo", () => {
    const fim = ROTEIRO.indexOf(FIM_DO_COMUM);
    expect(fim).toBeGreaterThan(0);
    const comum = specsDe(ROTEIRO.slice(0, fim));
    expect(comum.map((s) => s.spec)).toContain("agendamento");
    // a guarda de layout da faixa de dias (390 px) roda em todos os grupos, ao lado da última escolha
    expect(comum.map((s) => s.spec)).toContain("agendar-dia-visivel");
    expect(ROTEIRO).toContain(
      "$PW test tests/e2e/agendar-dia-visivel.spec.ts --project=mobile-chromium --retries=0",
    );
    // o CSS no HTML das telas com banco (o /agendar e a página da loja) também roda em todos
    expect(comum.map((s) => s.spec)).toContain("css-no-html-com-banco");
    expect(ROTEIRO).toContain(
      "$PW test tests/e2e/css-no-html-com-banco.spec.ts --project=mobile-chromium --retries=0",
    );
    expect(comum.filter((s) => s.grupo !== null)).toEqual([]);
  });

  it("todo spec longo é de um grupo só, e os três grupos têm specs", () => {
    const fim = ROTEIRO.indexOf(FIM_DO_COMUM);
    const portao = ROTEIRO.indexOf(PORTAO_DA_MIDIA);
    expect(portao).toBeGreaterThan(fim);
    const longos = specsDe(ROTEIRO.slice(fim, portao));
    expect(longos.filter((s) => s.grupo === null).map((s) => s.spec)).toEqual([]);
    const grupo1 = longos.filter((s) => s.grupo === "1").map((s) => s.spec);
    const grupo2 = longos.filter((s) => s.grupo === "2").map((s) => s.spec);
    const grupo3 = longos.filter((s) => s.grupo === "3").map((s) => s.spec);
    expect(grupo1.length).toBeGreaterThan(0);
    expect(grupo2.length).toBeGreaterThan(0);
    expect(grupo3.length).toBeGreaterThan(0);
    expect(grupo1.filter((s) => grupo2.includes(s) || grupo3.includes(s))).toEqual([]);
    expect(grupo2.filter((s) => grupo3.includes(s))).toEqual([]);
    // depois do portão só a mídia, que é do grupo 2 (os grupos 1 e 3 saem antes dela)
    expect([...new Set(specsDe(ROTEIRO.slice(portao)).map((s) => s.spec))]).toEqual([
      "atendimento-midia",
    ]);
  });

  it("o job do CI é uma matriz dos três grupos, sem fail-fast, e passa o grupo ao roteiro", () => {
    const job = blocoDoJob("e2e-agendamento-axe");
    expect(job).toMatch(
      /\n {4}strategy:\n {6}fail-fast: false\n {6}matrix:\n {8}grupo: \[1, 2, 3\]\n/,
    );
    expect(job).toContain("E2E_GRUPO: ${{ matrix.grupo }}");
    expect(job).toContain("bash scripts/e2e/agendamento-banco-local.sh");
    // o limite do passo não baixou (a regra proíbe reduzir timeout)
    expect(job).toMatch(/Booking e2e, then accessibility[^\n]*\n {8}timeout-minutes: 35\n/);
    // upload-artifact v4 recusa nome repetido: cada grupo sobe com o seu
    const artefatos = [...job.matchAll(/\n {10}name: ([^\n]+)/g)].map((m) => m[1]!);
    expect(artefatos.length).toBeGreaterThan(0);
    for (const nome of artefatos) expect(nome, nome).toContain("${{ matrix.grupo }}");
  });

  it("o release-gate exige o job dos três grupos com sucesso", () => {
    const gate = blocoDoJob("release-gate");
    expect(gate).toMatch(/needs:[\s\S]*\be2e-agendamento-axe,/);
    expect(gate).toContain("AGENDAMENTO_AXE_RESULT: ${{ needs.e2e-agendamento-axe.result }}");
    expect(gate).toContain('test "$AGENDAMENTO_AXE_RESULT" = success');
  });
});
