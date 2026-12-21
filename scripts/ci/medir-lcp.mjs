// Mede LCP/CLS das páginas públicas com o Lighthouse mobile, nas duas
// metodologias (devtools e simulate), e publica as medianas.
//
//   BASE_URL=https://localhost:4431 LIGHTHOUSE_CLI=<caminho do cli/index.js> \
//     node scripts/ci/medir-lcp.mjs
//
// Opcionais: EXECUCOES (padrão 5), SAIDA (padrão medicao-desempenho).
// Sai com 1 se alguma página e metodologia perder mais de uma execução; o
// resumo.json só fica com valido=true depois de todas as execuções.
import { spawnSync } from "node:child_process";
import { appendFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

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

// [nome, rota, texto que só aparece quando a página carregou os dados dela]
const PAGINAS = [
  ["home", "/", "agende beleza"],
  ["planos", "/planos", "dias grátis"],
  ["funcionalidades", "/funcionalidades", "agenda inteligente"],
  ["loja", "/espaco-aurora", "corte feminino"],
  ["agendar", "/agendar/espaco-aurora", "corte feminino"],
];
const METODOS = ["devtools", "simulate"];
const CONFIG = fileURLToPath(new URL("./lcp-conteudo.mjs", import.meta.url));
const TELA_DE_ERRO = [
  "algo deu errado",
  "não deu para carregar",
  "não foi possível carregar",
  "agendamento indisponível",
];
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

function medir(rota, esperado, metodo, arquivo) {
  rmSync(arquivo, { force: true });
  const processo = spawnSync(
    process.execPath,
    [
      cli,
      base + rota,
      `--throttling-method=${metodo}`,
      `--config-path=${CONFIG}`,
      "--only-categories=performance,conteudo",
      "--output=json",
      `--output-path=${arquivo}`,
      "--chrome-flags=--headless=new --no-sandbox --ignore-certificate-errors",
      "--max-wait-for-load=90000",
      "--quiet",
    ],
    { stdio: "inherit", timeout: 180_000 },
  );
  if (processo.status !== 0) return { erro: `lighthouse saiu com ${processo.status ?? "timeout"}` };
  const relatorio = JSON.parse(readFileSync(arquivo, "utf8"));
  if (relatorio.runtimeError) return { erro: relatorio.runtimeError.code };
  const final = new URL(relatorio.finalDisplayedUrl).pathname;
  if (final !== rota) return { erro: `redirecionou para ${final}` };
  const texto = (relatorio.audits["texto-visivel"]?.details?.texto ?? "").toLowerCase();
  if (!texto.includes(esperado.toLowerCase())) return { erro: `sem o conteúdo "${esperado}"` };
  const tela = TELA_DE_ERRO.find((frase) => texto.includes(frase));
  if (tela) return { erro: `tela de erro ("${tela}")` };
  const valores = {};
  for (const [nome, ler] of Object.entries(METRICAS)) valores[nome] = ler(relatorio);
  if (!Number.isFinite(valores.lcpMs) || !Number.isFinite(valores.cls)) {
    return { erro: "sem LCP ou CLS" };
  }
  return { valores, versao: relatorio.lighthouseVersion };
}

function consolidar() {
  const medianas = [];
  // medição interrompida não vale, mesmo que já haja amostras suficientes
  let valido = resultados.length === execucoes * PAGINAS.length * METODOS.length;
  for (const [pagina, rota] of PAGINAS) {
    for (const metodo of METODOS) {
      const validas = resultados.filter(
        (r) => r.pagina === pagina && r.metodo === metodo && !r.erro,
      );
      if (validas.length < minimoValidas) valido = false;
      const linha = { pagina, rota, metodo, validas: validas.length };
      for (const nome of Object.keys(METRICAS)) {
        const v = validas.map((r) => r.valores[nome]).filter(Number.isFinite);
        linha[nome] = v.length ? mediana(v) : null;
      }
      medianas.push(linha);
    }
  }
  // a classe da máquina do runner: comparar medições só vale entre máquinas
  // parecidas (scripts/ci/comparar-medicoes.mjs reprova acima de 15%)
  const indices = resultados
    .filter((r) => !r.erro)
    .map((r) => r.valores?.benchmarkIndex)
    .filter(Number.isFinite);
  const maquina = indices.length
    ? {
        benchmarkIndex: mediana(indices),
        minimo: Math.min(...indices),
        maximo: Math.max(...indices),
      }
    : null;
  const resumo = {
    commit: process.env.GITHUB_SHA ?? null,
    versaoLighthouse,
    valido,
    minimoValidas,
    execucoesPorPagina: execucoes,
    maquina,
    medianas,
    execucoes: resultados.map(({ versao: _versao, ...r }) => r),
  };
  // gravado a cada amostra: um job interrompido deixa o parcial, com valido=false
  writeFileSync(join(saida, "resumo.json"), `${JSON.stringify(resumo, null, 2)}\n`);
  return { medianas, valido, maquina };
}

mkdirSync(join(saida, "bruto"), { recursive: true });
const resultados = [];
let versaoLighthouse = null;
for (let i = 1; i <= execucoes; i++) {
  for (const metodo of METODOS) {
    for (const [pagina, rota, esperado] of PAGINAS) {
      const arquivo = join(saida, "bruto", `${metodo}-${i}-${pagina}.json`);
      let r;
      try {
        r = medir(rota, esperado, metodo, arquivo);
      } catch (e) {
        r = { erro: `relatório ilegível: ${e.message}` };
      }
      versaoLighthouse ??= r.versao ?? null;
      resultados.push({ execucao: i, metodo, pagina, ...r });
      consolidar();
      console.log(
        `${i}/${execucoes} ${metodo} ${pagina}: ` +
          (r.erro ? `FALHOU (${r.erro})` : `LCP ${Math.round(r.valores.lcpMs)} ms`),
      );
    }
  }
}
const { medianas, valido, maquina } = consolidar();
const falhas = resultados.filter((r) => r.erro);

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
  maquina
    ? `Máquina do runner: benchmarkIndex ${num(maquina.benchmarkIndex)} ` +
      `(${num(maquina.minimo)}–${num(maquina.maximo)} nas execuções). Compare só com ` +
      "`node scripts/ci/comparar-medicoes.mjs`: ele reprova par de máquinas com mais de 15% de diferença."
    : "**Sem benchmarkIndex: esta medição não serve para comparação.**",
  "",
  ...(valido ? [] : ["**MEDIÇÃO INVÁLIDA: há página com execuções válidas de menos.**", ""]),
  ...(falhas.length
    ? [
        `Execuções descartadas (${falhas.length}):`,
        "",
        ...falhas.map((f) => `- ${f.pagina} ${f.metodo} #${f.execucao}: ${f.erro}`),
        "",
      ]
    : []),
  "**Não é número de celular real.**",
  "",
  "- No `devtools`, a CPU 4× mais lenta é aplicada sobre a máquina do GitHub (veja o benchmarkIndex), não sobre um celular.",
  "- O banco roda na própria máquina, sem a latência até o Supabase de produção: o TTFB sai otimista.",
  "- A confirmação final vem dos dados de campo depois do deploy.",
  "",
].join("\n");
console.log(tabela);
if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, tabela);
if (!valido) {
  console.error(
    `alguma página/metodologia teve menos de ${minimoValidas} execuções válidas: medição não vale`,
  );
  process.exit(1);
}
