// Mede LCP/CLS das páginas públicas com o Lighthouse mobile, nas duas
// metodologias (devtools e simulate), e publica as medianas.
//
//   BASE_URL=https://localhost:4431 LIGHTHOUSE_CLI=<caminho do cli/index.js> \
//     node scripts/ci/medir-lcp.mjs
//
// Opcionais: EXECUCOES (padrão 5), SAIDA (padrão medicao-desempenho).
// Sai com 1 se alguma página e metodologia perder mais de uma execução; o
// resumo.json só fica com valido=true depois de todas as execuções.
//
// Modo A/B (dimensão 5): VARIANTES="base=https://localhost:4432,alvo=https://localhost:4431"
// no lugar de BASE_URL mede as duas versões no MESMO runner, intercaladas
// (medir-lcp-ordem.mjs), e grava SAIDA/<nome>/resumo.json de cada uma, no
// formato de sempre, para o comparar-medicoes.mjs. COMMITS="base=<sha>,alvo=<sha>"
// (opcional) põe o commit de cada uma no resumo.
import { spawnSync } from "node:child_process";
import { appendFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { lerVariantes, ordemDasMedicoes } from "./medir-lcp-ordem.mjs";

const cli = process.env.LIGHTHOUSE_CLI;
let variantes;
try {
  variantes = process.env.VARIANTES
    ? lerVariantes(process.env.VARIANTES)
    : process.env.BASE_URL
      ? [{ nome: null, url: process.env.BASE_URL }]
      : null;
} catch (e) {
  console.error(e.message);
  process.exit(2);
}
if (!variantes || !cli) {
  console.error("LIGHTHOUSE_CLI e BASE_URL (ou VARIANTES, no modo A/B) são obrigatórias");
  process.exit(2);
}
const commits = Object.fromEntries(
  String(process.env.COMMITS ?? "")
    .split(",")
    .map((p) => p.trim().split("="))
    .filter(([nome, sha]) => nome && /^[0-9a-f]{7,40}$/.test(sha ?? "")),
);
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

function medir(base, rota, esperado, metodo, arquivo) {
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

function consolidar(variante) {
  const { resultados, pasta } = variante;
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
    commit: (variante.nome ? commits[variante.nome] : process.env.GITHUB_SHA) ?? null,
    versaoLighthouse,
    valido,
    minimoValidas,
    execucoesPorPagina: execucoes,
    maquina,
    medianas,
    execucoes: resultados.map(({ versao: _versao, ...r }) => r),
  };
  // gravado a cada amostra: um job interrompido deixa o parcial, com valido=false
  writeFileSync(join(pasta, "resumo.json"), `${JSON.stringify(resumo, null, 2)}\n`);
  return { medianas, valido, maquina };
}

// uma pasta por variante no modo A/B; no modo de sempre, a própria SAIDA
for (const v of variantes) {
  v.pasta = v.nome ? join(saida, v.nome) : saida;
  v.resultados = [];
  mkdirSync(join(v.pasta, "bruto"), { recursive: true });
}
let versaoLighthouse = null;
const ordem = ordemDasMedicoes({ execucoes, metodos: METODOS, paginas: PAGINAS, variantes });
for (const { execucao: i, metodo, pagina: entrada, variante } of ordem) {
  const [pagina, rota, esperado] = entrada;
  const arquivo = join(variante.pasta, "bruto", `${metodo}-${i}-${pagina}.json`);
  let r;
  try {
    r = medir(variante.url, rota, esperado, metodo, arquivo);
  } catch (e) {
    r = { erro: `relatório ilegível: ${e.message}` };
  }
  versaoLighthouse ??= r.versao ?? null;
  variante.resultados.push({ execucao: i, metodo, pagina, ...r });
  consolidar(variante);
  console.log(
    `${variante.nome ? `[${variante.nome}] ` : ""}${i}/${execucoes} ${metodo} ${pagina}: ` +
      (r.erro ? `FALHOU (${r.erro})` : `LCP ${Math.round(r.valores.lcpMs)} ms`),
  );
}
let todasValidas = true;
for (const variante of variantes) {
  const { medianas, valido, maquina } = consolidar(variante);
  if (!valido) todasValidas = false;
  publicar(variante, medianas, valido, maquina);
}
if (!todasValidas) {
  console.error(
    `alguma página/metodologia teve menos de ${minimoValidas} execuções válidas: medição não vale`,
  );
  process.exit(1);
}

function publicar(variante, medianas, valido, maquina) {
  const falhas = variante.resultados.filter((r) => r.erro);

  const seg = (ms) => (ms === null ? "-" : (ms / 1000).toFixed(2));
  const num = (v, casas = 0) => (v === null ? "-" : v.toFixed(casas));
  const tabela = [
    `## LCP e CLS${variante.nome ? ` — ${variante.nome}${commits[variante.nome] ? ` (${commits[variante.nome].slice(0, 8)})` : ""}` : ""} (mediana de ${execucoes} execuções, Lighthouse ${versaoLighthouse ?? "?"})`,
    ...(variante.nome
      ? ["", "Modo A/B: as variantes foram medidas no mesmo runner, intercaladas."]
      : []),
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
}
