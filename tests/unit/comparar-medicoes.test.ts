import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import {
  comparar,
  diferencaDeClasse,
  indiceDaMaquina,
  relatorio,
} from "../../scripts/ci/comparar-medicoes.mjs";

const ROTEIRO = fileURLToPath(new URL("../../scripts/ci/comparar-medicoes.mjs", import.meta.url));

type Execucao = { erro?: string; valores?: { benchmarkIndex?: number } };

/** Um resumo.json do medir-lcp com uma página e as execuções dadas. */
function resumo(indices: number[], lcpMs = 2800, extra: { execucoes?: Execucao[] } = {}) {
  return {
    valido: true,
    medianas: [
      {
        pagina: "home",
        metodo: "simulate",
        lcpMs,
        fcpMs: 2180,
        tbtMs: 70,
        cls: 0,
        benchmarkIndex: indices[0],
      },
    ],
    execucoes: extra.execucoes ?? indices.map((i) => ({ valores: { benchmarkIndex: i } })),
  };
}

describe("indiceDaMaquina", () => {
  it("é a mediana das execuções válidas, sem as que falharam", () => {
    const r = resumo([], 0, {
      execucoes: [
        { valores: { benchmarkIndex: 3400 } },
        { valores: { benchmarkIndex: 3500 } },
        { valores: { benchmarkIndex: 3450 } },
        { erro: "timeout", valores: { benchmarkIndex: 900 } },
      ],
    });
    expect(indiceDaMaquina(r)).toBe(3450);
  });

  it("resumo antigo sem execuções usa as medianas por página", () => {
    const antigo = { valido: true, medianas: [{ benchmarkIndex: 2500 }, { benchmarkIndex: 2540 }] };
    expect(indiceDaMaquina(antigo)).toBe(2520);
  });

  it("null quando nada traz o índice", () => {
    expect(indiceDaMaquina({ valido: true, medianas: [{}], execucoes: [] })).toBeNull();
  });
});

describe("comparar", () => {
  it("mesma classe: devolve as linhas base → alvo", () => {
    const r = comparar(resumo([3550, 3540]), resumo([3440, 3420], 2500));
    expect(r.estado).toBe("ok");
    expect(r.linhas?.[0]).toMatchObject({
      pagina: "home",
      metodo: "simulate",
      lcpMs: { base: 2800, alvo: 2500 },
    });
    expect(relatorio(r)).toContain("2.80 → 2.50");
  });

  it("o caso real de 21/12 (2.530 contra 3.440) é reprovado", () => {
    const r = comparar(resumo([2530]), resumo([3440]));
    expect(r.estado).toBe("classes-diferentes");
    expect(r.diferenca).toBeCloseTo(0.36, 2);
    expect(r.linhas).toBeUndefined();
    expect(relatorio(r)).toContain("máquinas de classes diferentes");
  });

  it("a diferença é sobre a máquina mais lenta, nos dois sentidos", () => {
    expect(diferencaDeClasse(1000, 1150)).toBeCloseTo(0.15);
    expect(diferencaDeClasse(1150, 1000)).toBeCloseTo(0.15);
    expect(comparar(resumo([1000]), resumo([1150])).estado).toBe("ok");
    expect(comparar(resumo([1000]), resumo([1151])).estado).toBe("classes-diferentes");
    expect(comparar(resumo([1000]), resumo([1151]), 0.2).estado).toBe("ok");
  });

  it("páginas ou métodos diferentes entre base e alvo invalidam o par", () => {
    const outra = resumo([3000]);
    outra.medianas[0].metodo = "devtools";
    expect(comparar(resumo([3000]), outra)).toMatchObject({
      estado: "invalido",
      motivo: expect.stringContaining("home simulate"),
    });
    const vazia = { ...resumo([3000]), medianas: [] };
    expect(comparar(vazia, vazia)).toMatchObject({ estado: "invalido" });
  });

  it("entrada malformada não lança exceção", () => {
    expect(indiceDaMaquina(null)).toBeNull();
    expect(indiceDaMaquina({ medianas: [null], execucoes: [null] })).toBeNull();
    expect(comparar(null, resumo([3000])).estado).toBe("invalido");
  });

  it("resumo sem medianas é inválido, sem exceção", () => {
    expect(comparar(resumo([3000]), { valido: true, execucoes: [] })).toMatchObject({
      estado: "invalido",
      motivo: "a medição da alvo não traz medianas",
    });
  });

  it("medição inválida ou sem índice não compara", () => {
    expect(comparar({ ...resumo([3000]), valido: false }, resumo([3000])).estado).toBe("invalido");
    expect(comparar(resumo([3000]), { valido: true, medianas: [], execucoes: [] })).toMatchObject({
      estado: "invalido",
      motivo: "a medição da alvo não traz benchmarkIndex",
    });
  });
});

describe("roteiro na linha de comando", () => {
  let pasta = "";
  afterEach(() => {
    if (pasta) rmSync(pasta, { recursive: true, force: true });
    pasta = "";
  });

  function rodar(base: unknown, alvo: unknown, env: Record<string, string> = {}) {
    pasta = mkdtempSync(join(tmpdir(), "comparar-medicoes-"));
    writeFileSync(join(pasta, "base.json"), JSON.stringify(base));
    writeFileSync(join(pasta, "alvo.json"), JSON.stringify(alvo));
    return spawnSync(
      process.execPath,
      [ROTEIRO, join(pasta, "base.json"), join(pasta, "alvo.json")],
      { encoding: "utf8", env: { ...process.env, ...env } },
    );
  }

  it("sai com 0 e a tabela na mesma classe", () => {
    const r = rodar(resumo([3500]), resumo([3400]));
    expect(r.status).toBe(0);
    expect(r.stdout).toContain("| home | simulate |");
  });

  it("sai com 3 em classes diferentes, sem tabela", () => {
    const r = rodar(resumo([2530]), resumo([3440]));
    expect(r.status).toBe(3);
    expect(r.stdout).not.toContain("| home |");
  });

  it("sai com 1 se um resumo não vale e com 2 sem argumentos ou limite ruim", () => {
    expect(rodar({ ...resumo([3000]), valido: false }, resumo([3000])).status).toBe(1);
    expect(spawnSync(process.execPath, [ROTEIRO], { encoding: "utf8" }).status).toBe(2);
    expect(rodar(resumo([3000]), resumo([3000]), { LIMITE_CLASSE: "2" }).status).toBe(2);
  });
});
