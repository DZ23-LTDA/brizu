import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ORIGENS, escolherTentativas } from "../../scripts/ci/juntar-rotas-axe.mjs";

/*
 * O cobertura-axe-registro num rerun parcial: os jobs que passaram na tentativa anterior
 * não rodam de novo, e o artefato deles leva o número daquela tentativa. Vale, por
 * origem, a tentativa mais alta deste run; sem nenhuma, "rode o run inteiro".
 */
const ROTEIRO = resolve(__dirname, "../../scripts/ci/juntar-rotas-axe.mjs");
const RUN = "51008400635";
const pastas: string[] = [];

function montar(artefatos: Record<string, string | null>) {
  const pasta = mkdtempSync(join(tmpdir(), "rotas-axe-"));
  pastas.push(pasta);
  const entrada = join(pasta, "tentativas");
  for (const [nome, conteudo] of Object.entries(artefatos)) {
    mkdirSync(join(entrada, nome), { recursive: true });
    const origem = nome.match(/^axe-rotas-(.+)-\d+-\d+$/)?.[1] ?? "x";
    if (conteudo !== null) writeFileSync(join(entrada, nome, `rotas-${origem}.txt`), conteudo);
  }
  return { entrada, saida: join(pasta, "saida") };
}

function rodar(entrada: string, saida: string, tentativa: number) {
  const r = spawnSync(process.execPath, [ROTEIRO, entrada, saida, RUN, String(tentativa)], {
    encoding: "utf8",
  });
  return { codigo: r.status, saida: `${r.stdout}${r.stderr}` };
}

const todas = (tentativa: number, prefixo = "") =>
  Object.fromEntries(
    ORIGENS.map((o) => [`axe-rotas-${o}-${RUN}-${tentativa}`, `${prefixo}/${o}\n`]),
  );

afterEach(() => {
  for (const p of pastas.splice(0)) rmSync(p, { recursive: true, force: true });
});

describe("escolha da tentativa por origem", () => {
  it("fica com a mais alta até a atual, só deste run", () => {
    const { escolhidas, faltando } = escolherTentativas(
      [
        // a mais alta vence em qualquer ordem de leitura
        `axe-rotas-grupo-1-${RUN}-2`,
        `axe-rotas-grupo-1-${RUN}-1`,
        `axe-rotas-contraste-${RUN}-1`,
        `axe-rotas-grupo-2-${RUN}-1`,
        `axe-rotas-grupo-3-${RUN}-3`, // de uma tentativa futura: não vale
        `axe-rotas-grupo-3-999-2`, // de outro run: não vale
        `axe-rotas-descartavel-${RUN}-1`,
        `axe-rotas-contraste-${RUN}-2`,
        `axe-rotas-estranha-${RUN}-2`, // origem desconhecida: ignorada
      ],
      RUN,
      2,
    );
    expect(escolhidas.get("grupo-1")?.tentativa).toBe(2);
    expect(escolhidas.get("grupo-2")?.tentativa).toBe(1);
    expect(escolhidas.get("descartavel")?.tentativa).toBe(1);
    expect(escolhidas.get("contraste")?.tentativa).toBe(2);
    expect(faltando).toEqual(["grupo-3"]);
  });
});

describe("juntar-rotas-axe.mjs", () => {
  it("run inteiro na primeira tentativa: as cinco origens, uma cópia cada", () => {
    const { entrada, saida } = montar(todas(1));
    const r = rodar(entrada, saida, 1);
    expect(r.codigo).toBe(0);
    expect(readdirSync(saida).sort()).toEqual(ORIGENS.map((o) => `rotas-${o}.txt`).sort());
  });

  it("rerun parcial: os jobs que passaram antes valem pela tentativa deles, os refeitos pela nova", () => {
    // tentativa 1: o grupo 2 caiu por ambiente (sem artefato); tentativa 2: só ele rodou
    const artefatos = todas(1, "/t1");
    delete artefatos[`axe-rotas-grupo-2-${RUN}-1`];
    artefatos[`axe-rotas-grupo-2-${RUN}-2`] = "/t2/grupo-2\n";
    const { entrada, saida } = montar(artefatos);
    const r = rodar(entrada, saida, 2);
    expect(r.codigo).toBe(0);
    expect(readFileSync(join(saida, "rotas-grupo-2.txt"), "utf8")).toBe("/t2/grupo-2\n");
    expect(readFileSync(join(saida, "rotas-grupo-1.txt"), "utf8")).toBe("/t1/grupo-1\n");
    expect(r.saida).toContain("origem grupo-1: tentativa 1 (anterior, job não rodou de novo)");
  });

  it("a tentativa nova vence a antiga da mesma origem", () => {
    const { entrada, saida } = montar({ ...todas(1, "/velha"), ...todas(2, "/nova") });
    expect(rodar(entrada, saida, 2).codigo).toBe(0);
    for (const o of ORIGENS) {
      expect(readFileSync(join(saida, `rotas-${o}.txt`), "utf8")).toBe(`/nova/${o}\n`);
    }
  });

  it("origem sem registro em nenhuma tentativa: falha com 'rode o run inteiro'", () => {
    const artefatos = todas(2);
    delete artefatos[`axe-rotas-contraste-${RUN}-2`];
    const { entrada, saida } = montar(artefatos);
    const r = rodar(entrada, saida, 2);
    expect(r.codigo).toBe(1);
    expect(r.saida).toContain("contraste (nenhuma tentativa deste run)");
    expect(r.saida).toContain("Rode o run inteiro");
  });

  it("artefato sem o arquivo da origem também falha, sem esconder", () => {
    const artefatos: Record<string, string | null> = todas(1);
    artefatos[`axe-rotas-descartavel-${RUN}-1`] = null;
    const { entrada, saida } = montar(artefatos);
    const r = rodar(entrada, saida, 1);
    expect(r.codigo).toBe(1);
    expect(r.saida).toContain("descartavel (artefato");
  });

  it("sem nenhum artefato (pasta ausente): falha, nunca verde", () => {
    const pasta = mkdtempSync(join(tmpdir(), "rotas-axe-"));
    pastas.push(pasta);
    const r = rodar(join(pasta, "nao-existe"), join(pasta, "saida"), 1);
    expect(r.codigo).toBe(1);
    for (const o of ORIGENS) expect(r.saida).toContain(`${o} (nenhuma tentativa deste run)`);
  });

  it("argumentos errados: saída 2", () => {
    expect(rodar("a", "b", 0).codigo).toBe(2);
  });
});
