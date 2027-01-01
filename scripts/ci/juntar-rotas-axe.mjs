#!/usr/bin/env node
/*
 * Junta o registro de rotas do axe de cada origem para o job cobertura-axe-registro,
 * também num rerun parcial (rerun --failed): os jobs que passaram na tentativa
 * anterior não rodam de novo e o artefato deles leva o número daquela tentativa.
 *
 * Entrada: uma pasta com uma subpasta por artefato baixado, no nome
 * axe-rotas-<origem>-<run_id>-<tentativa> (download-artifact sem merge-multiple).
 * Para cada origem esperada vale a tentativa mais alta, até a atual, deste run.
 * Só existe artefato de tentativa que chegou ao fim da varredura: o upload do
 * axe-rotas-* roda com if: success() (.github/workflows/ci.yml), então o
 * registro de uma tentativa que falhou no meio nunca entra aqui.
 * Origem sem registro em nenhuma tentativa: falha com "rode o run inteiro".
 *
 * Uso: node scripts/ci/juntar-rotas-axe.mjs <entrada> <saida> <run_id> <tentativa>
 */
import { copyFileSync, existsSync, mkdirSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

export const ORIGENS = ["grupo-1", "grupo-2", "grupo-3", "descartavel", "contraste"];

/**
 * Escolhe, para cada origem, a pasta da tentativa mais alta (até `tentativa`) do run.
 * @param {string[]} nomes nomes das subpastas (artefatos)
 * @returns {{ escolhidas: Map<string, { nome: string, tentativa: number }>, faltando: string[] }}
 */
export function escolherTentativas(nomes, runId, tentativa) {
  const escolhidas = new Map();
  for (const nome of nomes) {
    const m = nome.match(/^axe-rotas-(.+)-(\d+)-(\d+)$/);
    if (!m || m[2] !== String(runId)) continue;
    const [, origem, , t] = m;
    const n = Number(t);
    if (!ORIGENS.includes(origem) || n < 1 || n > tentativa) continue;
    const atual = escolhidas.get(origem);
    if (!atual || n > atual.tentativa) escolhidas.set(origem, { nome, tentativa: n });
  }
  const faltando = ORIGENS.filter((o) => !escolhidas.has(o));
  return { escolhidas, faltando };
}

function principal(argv) {
  const [entrada, saida, runId, tentativaTxt] = argv;
  const tentativa = Number(tentativaTxt);
  if (!entrada || !saida || !/^\d+$/.test(runId ?? "") || !(tentativa >= 1)) {
    console.error("uso: juntar-rotas-axe.mjs <entrada> <saida> <run_id> <tentativa>");
    return 2;
  }
  const nomes = existsSync(entrada)
    ? readdirSync(entrada, { withFileTypes: true })
        .filter((e) => e.isDirectory())
        .map((e) => e.name)
    : [];
  const { escolhidas, faltando } = escolherTentativas(nomes, runId, tentativa);
  const semArquivo = [];
  mkdirSync(saida, { recursive: true });
  for (const [origem, { nome, tentativa: t }] of escolhidas) {
    const arquivo = join(entrada, nome, `rotas-${origem}.txt`);
    if (!existsSync(arquivo)) {
      semArquivo.push(`${origem} (artefato ${nome} sem rotas-${origem}.txt)`);
      continue;
    }
    copyFileSync(arquivo, join(saida, `rotas-${origem}.txt`));
    console.log(
      `origem ${origem}: tentativa ${t}${t < tentativa ? " (anterior, job não rodou de novo)" : ""}`,
    );
  }
  const problemas = [...faltando.map((o) => `${o} (nenhuma tentativa deste run)`), ...semArquivo];
  if (problemas.length > 0) {
    console.error(
      `::error title=Registro do axe incompleto::sem registro de varredura concluída de: ${problemas.join(", ")}. Rode o run inteiro (Re-run all jobs), não só os que falharam.`,
    );
    return 1;
  }
  return 0;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  process.exit(principal(process.argv.slice(2)));
}
