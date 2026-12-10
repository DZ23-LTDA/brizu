// Mede LCP/CLS das páginas públicas com o Lighthouse mobile, nas duas
// metodologias (devtools e simulate), e publica as medianas.
//
//   BASE_URL=https://localhost:4431 LIGHTHOUSE_CLI=<caminho do cli/index.js> \
//     node scripts/ci/medir-lcp.mjs
//
// Opcionais: EXECUCOES (padrão 5), SAIDA (padrão medicao-desempenho).
// Sai com 1 se alguma página e metodologia perder mais de uma execução.
import { spawnSync } from "node:child_process";
import { appendFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const base = process.env.BASE_URL;
const cli = process.env.LIGHTHOUSE_CLI;
if (!base || !cli) {
  console.error("BASE_URL e LIGHTHOUSE_CLI são obrigatórias");
  process.exit(2);
}
const execucoes = Number(process.env.EXECUCOES || 5);
if (!Number.isInteger(execucoes) || execucoes < 1) {
  console.error("EXECUCOES precisa ser um inteiro maior que zero");
  process.exit(2);
}
const saida = process.env.SAIDA || "medicao-desempenho";
const minimoValidas = Math.max(1, execucoes - 1);

const PAGINAS = [
  ["home", "/"],
  ["planos", "/planos"],
  ["funcionalidades", "/funcionalidades"],
  ["loja", "/espaco-aurora"],
  ["agendar", "/agendar/espaco-aurora"],
];
const METODOS = ["devtools", "simulate"];
const METRICAS = {
  lcpMs: (r) => r.audits["largest-contentful-paint"]?.numericValue,
  cls: (r) => r.audits["cumulative-layout-shift"]?.numericValue,
  tbtMs: (r) => r.audits["total-blocking-time"]?.numericValue,
  fcpMs: (r) => r.audits["first-contentful-paint"]?.numericValue,
  ttfbMs: (r) => r.audits["server-response-time"]?.numericValue,
  pesoBytes: (r) => r.audits["total-byte-weight"]?.numericValue,
  benchmarkIndex: (r) => r.environment?.benchmarkIndex,
};

function mediana(valores) {
  const v = [...valores].sort((a, b) => a - b);
  const meio = Math.floor(v.length / 2);
  return v.length % 2 ? v[meio] : (v[meio - 1] + v[meio]) / 2;
}

function medir(rota, metodo, arquivo) {
  rmSync(arquivo, { force: true });
  const processo = spawnSync(
    process.execPath,
    [
      cli,
      base + rota,
      `--throttling-method=${metodo}`,
      "--only-categories=performance",
      "--output=json",
      `--output-path=${arquivo}`,
      "--chrome-flags=--headless=new --no-sandbox --ignore-certificate-errors",
      "--max-wait-for-load=90000",
      "--quiet",
    ],
    { stdio: "inherit", timeout: 300_000 },
  );
  if (processo.status !== 0) return { erro: `lighthouse saiu com ${processo.status ?? "timeout"}` };
  const relatorio = JSON.parse(readFileSync(arquivo, "utf8"));
  if (relatorio.runtimeError) return { erro: relatorio.runtimeError.code };
  const final = new URL(relatorio.finalDisplayedUrl).pathname;
  if (final !== rota) return { erro: `redirecionou para ${final}` };
  const valores = {};
  for (const [nome, ler] of Object.entries(METRICAS)) valores[nome] = ler(relatorio);
  if (!Number.isFinite(valores.lcpMs) || !Number.isFinite(valores.cls)) {
    return { erro: "sem LCP ou CLS" };
  }
  return { valores, versao: relatorio.lighthouseVersion };
}

mkdirSync(join(saida, "bruto"), { recursive: true });
const resultados = [];
let versaoLighthouse = null;
for (let i = 1; i <= execucoes; i++) {
  for (const metodo of METODOS) {
    for (const [pagina, rota] of PAGINAS) {
      const arquivo = join(saida, "bruto", `${metodo}-${i}-${pagina}.json`);
      const r = medir(rota, metodo, arquivo);
      versaoLighthouse ??= r.versao ?? null;
      resultados.push({ execucao: i, metodo, pagina, ...r });
      console.log(
        `${i}/${execucoes} ${metodo} ${pagina}: ` +
          (r.erro ? `FALHOU (${r.erro})` : `LCP ${Math.round(r.valores.lcpMs)} ms`),
      );
    }
  }
}

const medianas = [];
let insuficiente = false;
for (const [pagina, rota] of PAGINAS) {
  for (const metodo of METODOS) {
    const validas = resultados.filter((r) => r.pagina === pagina && r.metodo === metodo && !r.erro);
    if (validas.length < minimoValidas) insuficiente = true;
    const linha = { pagina, rota, metodo, validas: validas.length };
    for (const nome of Object.keys(METRICAS)) {
      const v = validas.map((r) => r.valores[nome]).filter(Number.isFinite);
      linha[nome] = v.length ? mediana(v) : null;
    }
    medianas.push(linha);
  }
}

const resumo = {
  commit: process.env.GITHUB_SHA ?? null,
  versaoLighthouse,
  execucoesPorPagina: execucoes,
  medianas,
  execucoes: resultados.map(({ versao: _versao, ...r }) => r),
};
writeFileSync(join(saida, "resumo.json"), `${JSON.stringify(resumo, null, 2)}\n`);

const seg = (ms) => (ms === null ? "-" : (ms / 1000).toFixed(2));
const num = (v, casas = 0) => (v === null ? "-" : v.toFixed(casas));
const tabela = [
  `## LCP e CLS (mediana de ${execucoes} execuções, Lighthouse ${versaoLighthouse ?? "?"})`,
  "",
  "| Página | Metodologia | LCP (s) | CLS | FCP (s) | TBT (ms) | TTFB (ms) | Peso (KiB) | benchmarkIndex | Válidas |",
  "|---|---|---|---|---|---|---|---|---|---|",
  ...medianas.map(
    (m) =>
      `| ${m.pagina} | ${m.metodo} | ${seg(m.lcpMs)} | ${num(m.cls, 3)} | ${seg(m.fcpMs)} | ` +
      `${num(m.tbtMs)} | ${num(m.ttfbMs)} | ` +
      `${num(m.pesoBytes === null ? null : m.pesoBytes / 1024)} | ${num(m.benchmarkIndex)} | ` +
      `${m.validas}/${execucoes} |`,
  ),
  "",
  "**Não é número de celular real.**",
  "",
  "- No `devtools`, a CPU 4× mais lenta é aplicada sobre a máquina do GitHub (veja o benchmarkIndex), não sobre um celular.",
  "- O banco roda na própria máquina, sem a latência até o Supabase de produção: o TTFB sai otimista.",
  "- A confirmação final vem dos dados de campo depois do deploy.",
  "",
].join("\n");
console.log(tabela);
if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, tabela);
if (insuficiente) {
  console.error(
    `alguma página/metodologia teve menos de ${minimoValidas} execuções válidas: medição não vale`,
  );
  process.exit(1);
}
