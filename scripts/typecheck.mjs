/**
 * `npm run typecheck`: tsc --noEmit com memória suficiente e aviso claro quando o node aborta.
 *
 * O projeto passa de 2 GB no tsc. Sem teto explícito o node morre no meio e a saída fica sem
 * nenhuma linha "error TS", o que parece sucesso para quem só conta erros.
 *
 * Argumentos extras vão para o tsc (ex.: `npm run typecheck -- -p tsconfig.json`).
 * Um teto já definido em NODE_OPTIONS é respeitado.
 * Contrato: scripts/typecheck.test.mjs.
 */
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { constants } from "node:os";
import { pathToFileURL } from "node:url";

const TETO_MB = 4096;
/** `ts.ExitStatus` do TypeScript 5.9 vai de 0 (sem erro) a 4; código maior não vem do tsc. */
const MAIOR_CODIGO_DO_TSC = 4;

export function argumentosDoNode(env) {
  // Casa também --max-old-space-size-percentage.
  const jaTemTeto = /--max[-_]old[-_]space[-_]size/.test(env.NODE_OPTIONS ?? "");
  return jaTemTeto ? [] : [`--max-old-space-size=${TETO_MB}`];
}

export function typecheck(
  args,
  {
    tsc = createRequire(import.meta.url).resolve("typescript/bin/tsc"),
    env = process.env,
    stdio = "inherit",
  } = {},
) {
  const r = spawnSync(process.execPath, [...argumentosDoNode(env), tsc, "--noEmit", ...args], {
    env,
    stdio,
    encoding: "utf8",
  });
  const codigo = r.status ?? 128 + (constants.signals[r.signal] ?? 0);
  const abortou = Boolean(r.error || r.signal) || codigo > MAIOR_CODIGO_DO_TSC;
  const aviso = abortou
    ? `\nTYPECHECK ABORTOU (${r.error?.message ?? r.signal ?? `código ${codigo}`}; ` +
      "provável falta de memória): isto NÃO é um resultado, os tipos não foram conferidos."
    : "";
  return { codigo: r.error ? 1 : codigo, aviso, saida: `${r.stdout ?? ""}${r.stderr ?? ""}` };
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const { codigo, aviso } = typecheck(process.argv.slice(2));
  if (aviso) console.error(aviso);
  process.exitCode = codigo;
}
