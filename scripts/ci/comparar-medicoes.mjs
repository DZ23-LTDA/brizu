// Compara duas medições do medir-desempenho (resumo.json da base e do alvo) e
// só aceita o par se as duas rodaram em máquinas da mesma classe.
//
//   node scripts/ci/comparar-medicoes.mjs <base>/resumo.json <alvo>/resumo.json
//
// Opcional: LIMITE_CLASSE (padrão 0.15): a maior diferença relativa aceita
// entre os benchmarkIndex das duas máquinas.
//
// Saída: 0 com a tabela de diferenças; 1 se algum dos resumos não vale
// (medição inválida ou sem benchmarkIndex); 3 se as máquinas são de classes
// diferentes. Nesse caso a tabela não sai: comparar máquinas diferentes
// exagera ou esconde o ganho (caso de 21/12: base com 2.530 e alvo com 3.440).
import { readFileSync, realpathSync } from "node:fs";
import { pathToFileURL } from "node:url";

export const LIMITE_PADRAO = 0.15;
const METRICAS = [
  ["lcpMs", "LCP (s)", (v) => (v / 1000).toFixed(2)],
  ["fcpMs", "FCP (s)", (v) => (v / 1000).toFixed(2)],
  ["tbtMs", "TBT (ms)", (v) => v.toFixed(0)],
  ["cls", "CLS", (v) => v.toFixed(3)],
];

function mediana(valores) {
  const v = [...valores].sort((a, b) => a - b);
  const meio = Math.floor(v.length / 2);
  return v.length % 2 ? v[meio] : (v[meio - 1] + v[meio]) / 2;
}

/**
 * benchmarkIndex da máquina de uma medição: a mediana de todas as execuções
 * válidas (cada uma traz o seu). Resumo antigo, sem execuções: a mediana das
 * medianas por página. null quando nada traz o índice.
 */
export function indiceDaMaquina(resumo) {
  const porExecucao = (Array.isArray(resumo?.execucoes) ? resumo.execucoes : [])
    .filter((e) => e && !e.erro)
    .map((e) => e.valores?.benchmarkIndex)
    .filter(Number.isFinite);
  if (porExecucao.length) return mediana(porExecucao);
  const porPagina = (Array.isArray(resumo?.medianas) ? resumo.medianas : [])
    .map((m) => m?.benchmarkIndex)
    .filter(Number.isFinite);
  return porPagina.length ? mediana(porPagina) : null;
}

/** Diferença relativa entre as duas máquinas, sobre a mais lenta. */
export function diferencaDeClasse(a, b) {
  return Math.abs(a - b) / Math.min(a, b);
}

/**
 * Compara base e alvo. Devolve { estado, motivo?, indices, diferenca?, linhas? }:
 * estado "invalido" (um resumo não vale), "classes-diferentes" ou "ok".
 */
export function comparar(base, alvo, limite = LIMITE_PADRAO) {
  for (const [nome, r] of [
    ["base", base],
    ["alvo", alvo],
  ]) {
    if (r?.valido !== true) return { estado: "invalido", motivo: `a medição da ${nome} não vale` };
    if (!Array.isArray(r.medianas))
      return { estado: "invalido", motivo: `a medição da ${nome} não traz medianas` };
  }
  const indices = { base: indiceDaMaquina(base), alvo: indiceDaMaquina(alvo) };
  for (const nome of ["base", "alvo"]) {
    if (!Number.isFinite(indices[nome]) || indices[nome] <= 0)
      return {
        estado: "invalido",
        motivo: `a medição da ${nome} não traz benchmarkIndex`,
        indices,
      };
  }
  // as duas medições têm de cobrir as mesmas páginas e métodos: um par que só
  // existe de um lado esconderia uma comparação incompleta
  const chave = (m) => `${m?.pagina} ${m?.metodo}`;
  const pares = (r) => new Set(r.medianas.map(chave));
  const [pb, pa] = [pares(base), pares(alvo)];
  const soDeUmLado = [...pb, ...pa].filter((p) => !pb.has(p) || !pa.has(p));
  if (soDeUmLado.length || pb.size === 0)
    return {
      estado: "invalido",
      motivo: pb.size
        ? `as medições não cobrem as mesmas páginas e métodos (${[...new Set(soDeUmLado)].join(", ")})`
        : "as medições não trazem nenhuma página",
      indices,
    };
  const diferenca = diferencaDeClasse(indices.base, indices.alvo);
  if (diferenca > limite) return { estado: "classes-diferentes", indices, diferenca };
  const linhas = [];
  for (const m of alvo.medianas) {
    const b = base.medianas.find((x) => chave(x) === chave(m));
    const linha = { pagina: m.pagina, metodo: m.metodo };
    for (const [chave] of METRICAS) linha[chave] = { base: b[chave], alvo: m[chave] };
    linhas.push(linha);
  }
  return { estado: "ok", indices, diferenca, linhas };
}

/** Texto em markdown do resultado, para o terminal e o resumo do job. */
export function relatorio(r, limite = LIMITE_PADRAO) {
  const pct = (v) => `${(v * 100).toFixed(0)}%`;
  const maquinas = r.indices
    ? `benchmarkIndex: base ${r.indices.base ?? "-"}, alvo ${r.indices.alvo ?? "-"}`
    : "";
  if (r.estado === "invalido") return `**COMPARAÇÃO INVÁLIDA:** ${r.motivo}. ${maquinas}`.trim();
  if (r.estado === "classes-diferentes")
    return (
      `**COMPARAÇÃO INVÁLIDA: máquinas de classes diferentes** (${maquinas}; diferença ` +
      `${pct(r.diferenca)}, limite ${pct(limite)}). Meça a base de novo até as duas ` +
      "caírem na mesma classe."
    );
  const fmt = (f, v) => (Number.isFinite(v) ? f(v) : "-");
  return [
    `Mesma classe de máquina (${maquinas}; diferença ${pct(r.diferenca)}).`,
    "",
    `| Página | Metodologia | ${METRICAS.map(([, t]) => t).join(" | ")} |`,
    `|---|---|${METRICAS.map(() => "---").join("|")}|`,
    ...r.linhas.map(
      (l) =>
        `| ${l.pagina} | ${l.metodo} | ` +
        METRICAS.map(([c, , f]) => `${fmt(f, l[c].base)} → ${fmt(f, l[c].alvo)}`).join(" | ") +
        " |",
    ),
  ].join("\n");
}

// executado direto (não importado): compara caminhos reais, que valem com link
// simbólico, /tmp → /private/tmp e barras do Windows
const executadoDireto = (() => {
  try {
    return (
      Boolean(process.argv[1]) &&
      pathToFileURL(realpathSync(process.argv[1])).href === import.meta.url
    );
  } catch {
    return false;
  }
})();

if (executadoDireto) {
  const [arquivoBase, arquivoAlvo] = process.argv.slice(2);
  if (!arquivoBase || !arquivoAlvo) {
    console.error("uso: comparar-medicoes.mjs <base>/resumo.json <alvo>/resumo.json");
    process.exit(2);
  }
  const limite = Number(process.env.LIMITE_CLASSE ?? LIMITE_PADRAO);
  if (!(limite > 0 && limite < 1)) {
    console.error("LIMITE_CLASSE precisa ser um número entre 0 e 1");
    process.exit(2);
  }
  const ler = (f) => JSON.parse(readFileSync(f, "utf8"));
  const r = comparar(ler(arquivoBase), ler(arquivoAlvo), limite);
  console.log(relatorio(r, limite));
  process.exit(r.estado === "ok" ? 0 : r.estado === "classes-diferentes" ? 3 : 1);
}
