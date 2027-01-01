#!/usr/bin/env node
/**
 * Importa os feriados estaduais e municipais de um ano para o banco
 * (migração 20261124002740), a partir do conjunto aberto feriados-brasil
 * (github.com/joaopbini/feriados-brasil, licença MIT, (c) João Felipe
 * Pizzolotto Bini), num commit FIXO da fonte.
 *
 *   node scripts/feriados/importar-feriados-regionais.mjs --ano 2026 --saida carga-2026.sql
 *   node scripts/feriados/importar-feriados-regionais.mjs --ano 2026 --container brizu-supabase-db
 *   node scripts/feriados/importar-feriados-regionais.mjs --ano 2026 --pasta ./dados --saida x.sql
 *
 * --saida grava o SQL da carga (o operador roda com psql como postgres no
 * banco de destino); --container roda direto num contêiner local.
 * --commit <sha> troca o commit fixo da fonte: só depois de revisar a diferença
 * entre os dois commits (a versão gravada no banco diz qual foi usado).
 * --pasta lê <pasta>/estadual-<ano>.json e <pasta>/municipal-<ano>.json em vez
 * de baixar: para ensaio e teste; em produção, use o commit fixo.
 *
 * Este roteiro só confere a forma dos arquivos (listas de objetos com os
 * campos esperados, tamanho) e grava a versão: o commit e o SHA-256 de cada
 * arquivo. Quem decide é o banco: private.brizu_importar_feriados_regionais
 * valida linha a linha (data, ano, UF, código IBGE) e recusa a carga INTEIRA
 * se uma linha estiver errada; nada fica pela metade.
 */
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

export const FONTE = "feriados-brasil (github.com/joaopbini/feriados-brasil, licença MIT)";
// commit da fonte conferido em 16/12/2026; trocar só depois de revisar a diferença
export const COMMIT_PADRAO = "f89f5bd7eac7397b477beb0dd5ce26d5d2449919";
const BASE = "https://raw.githubusercontent.com/joaopbini/feriados-brasil";
const LIMITE_BYTES = 10 * 1024 * 1024;
const CAMPOS = ["data", "nome", "tipo", "uf", "codigo_ibge"];

function conferirAno(ano) {
  if (!Number.isInteger(ano) || ano < 2000 || ano > 2100) throw new Error(`ano inválido: ${ano}`);
}

export function urlDoArquivo(commit, tipo, ano) {
  if (!/^[0-9a-f]{40}$/.test(commit)) throw new Error("commit tem de ser um SHA de 40 caracteres");
  if (tipo !== "estadual" && tipo !== "municipal") throw new Error(`tipo inválido: ${tipo}`);
  conferirAno(ano);
  return `${BASE}/${commit}/dados/feriados/${tipo}/json/${ano}.json`;
}

/** Confere a forma: lista não vazia de objetos com os cinco campos. Devolve a lista. */
export function conferirForma(texto, rotulo) {
  if (Buffer.byteLength(texto, "utf8") > LIMITE_BYTES) {
    throw new Error(`${rotulo}: arquivo maior que ${LIMITE_BYTES} bytes`);
  }
  let lista;
  try {
    lista = JSON.parse(texto);
  } catch {
    throw new Error(`${rotulo}: não é JSON válido`);
  }
  if (!Array.isArray(lista) || lista.length === 0) {
    throw new Error(`${rotulo}: tem de ser uma lista não vazia`);
  }
  lista.forEach((item, i) => {
    if (item === null || typeof item !== "object" || Array.isArray(item)) {
      throw new Error(`${rotulo} #${i + 1}: não é um objeto`);
    }
    for (const campo of CAMPOS) {
      if (!(campo in item)) throw new Error(`${rotulo} #${i + 1}: falta o campo ${campo}`);
    }
  });
  return lista;
}

export function sha256(texto) {
  return createHash("sha256").update(texto, "utf8").digest("hex");
}

/** Delimitador $tag$ que não aparece no texto (o JSON vai literal no SQL). */
function cifrao(texto, base) {
  let n = 0;
  let tag = `$${base}$`;
  while (texto.includes(tag)) tag = `$${base}${++n}$`;
  return tag;
}

function literal(texto) {
  return `'${texto.replaceAll("'", "''")}'`;
}

/** O SQL da carga: uma chamada só, numa transação (ON_ERROR_STOP no psql). */
export function montarSql({ ano, commit, estadual, municipal }) {
  conferirAno(ano);
  // commit nulo = arquivos de uma pasta local (--pasta): a versão diz isso
  const origem = commit ?? "pasta-local";
  const versao = `${origem} estadual:${sha256(estadual)} municipal:${sha256(municipal)}`;
  const e = cifrao(estadual, "estaduais");
  const m = cifrao(municipal, "municipais");
  return [
    "-- Gerado por scripts/feriados/importar-feriados-regionais.mjs; rode como postgres:",
    "--   psql -v ON_ERROR_STOP=1 -f <este arquivo>",
    `-- Fonte: ${FONTE}`,
    "BEGIN;",
    "SELECT private.brizu_importar_feriados_regionais(",
    `  ${ano}, ${literal(FONTE)}, ${literal(versao)},`,
    `  ${e}${estadual}${e}::jsonb,`,
    `  ${m}${municipal}${m}::jsonb);`,
    "COMMIT;",
    "",
  ].join("\n");
}

/**
 * O que dizer ao operador depois do psql. Só um ERROR do próprio banco garante
 * que nada mudou (a transação foi desfeita); qualquer outra falha de execução
 * pode ter acontecido depois do COMMIT, e o resultado é incerto.
 */
export function explicarResultado(ano, status, stdout, stderr, erroAoRodar) {
  conferirAno(ano);
  if (erroAoRodar) {
    // o processo nem começou (ex.: docker ausente): nada foi enviado ao banco
    return `a carga de ${ano} não rodou (nada foi enviado ao banco): ${erroAoRodar}`;
  }
  if (status === 0) return `carga de ${ano} aplicada: ${stdout.trim()}`;
  const saida = `${stderr}\n${stdout}`.trim();
  if (/^(psql:[^\n]*)?ERROR:/m.test(saida) || /\bERROR:\s/.test(saida)) {
    return `carga de ${ano} recusada pelo banco (nada mudou): ${saida}`;
  }
  return (
    `resultado incerto da carga de ${ano} (a execução falhou sem confirmação; a carga pode ter sido gravada): ${saida}\n` +
    `Antes de repetir, confira: select ano, versao, carregado_em from ` +
    `public.brizu_feriados_regionais_cargas where ano = ${ano};`
  );
}

function argumentos(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i += 2) {
    const chave = argv[i];
    if (!chave?.startsWith("--") || argv[i + 1] === undefined) {
      throw new Error(`argumento inválido: ${chave ?? ""}`);
    }
    out[chave.slice(2)] = argv[i + 1];
  }
  return out;
}

async function baixar(url) {
  // 60 s no máximo: uma conexão parada não deixa o passo do deploy pendurado
  const resposta = await fetch(url, { redirect: "error", signal: AbortSignal.timeout(60_000) });
  if (!resposta.ok) throw new Error(`${url}: HTTP ${resposta.status}`);
  // o limite vale antes de ler o corpo inteiro (o tamanho anunciado e o lido)
  const anunciado = Number(resposta.headers.get("content-length") ?? 0);
  if (anunciado > LIMITE_BYTES) throw new Error(`${url}: arquivo maior que ${LIMITE_BYTES} bytes`);
  const partes = [];
  let lidos = 0;
  for await (const parte of resposta.body) {
    lidos += parte.length;
    if (lidos > LIMITE_BYTES) throw new Error(`${url}: arquivo maior que ${LIMITE_BYTES} bytes`);
    partes.push(parte);
  }
  return Buffer.concat(partes).toString("utf8");
}

async function principal() {
  const a = argumentos(process.argv.slice(2));
  const ano = Number(a.ano);
  const commit = a.commit ?? COMMIT_PADRAO;
  if (!a.saida && !a.container) throw new Error("diga --saida <arquivo.sql> ou --container <nome>");
  const ler = async (tipo) =>
    a.pasta
      ? readFileSync(join(a.pasta, `${tipo}-${ano}.json`), "utf8")
      : baixar(urlDoArquivo(commit, tipo, ano));
  urlDoArquivo(commit, "estadual", ano); // confere commit e ano antes de qualquer rede
  const estadual = await ler("estadual");
  const municipal = await ler("municipal");
  const nE = conferirForma(estadual, "estadual").length;
  const nM = conferirForma(municipal, "municipal").length;
  const sql = montarSql({ ano, commit: a.pasta ? null : commit, estadual, municipal });
  if (a.saida) {
    writeFileSync(a.saida, sql, "utf8");
    console.log(`carga de ${ano} gravada em ${a.saida} (${nE} estaduais, ${nM} municipais brutos)`);
    return;
  }
  const r = spawnSync(
    "docker",
    [
      "exec",
      "-i",
      a.container,
      "psql",
      "-U",
      "postgres",
      "-d",
      "postgres",
      "-v",
      "ON_ERROR_STOP=1",
      "-qtA",
    ],
    { input: sql, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 },
  );
  // "não rodou" só quando o docker nem pôde ser iniciado (programa ausente ou sem
  // permissão); qualquer outro erro (tempo, E/S, sinal) pode vir depois da carga
  const naoIniciou = r.error && ["ENOENT", "EACCES"].includes(r.error.code) && !r.pid && !r.signal;
  const naoRodou = naoIniciou ? r.error.message : null;
  const erroDepois = r.error && !naoIniciou ? `erro ao rodar: ${r.error.message}\n` : "";
  const sinal = r.signal ? `processo encerrado por ${r.signal}` : "";
  console.log(
    explicarResultado(
      ano,
      r.status,
      r.stdout ?? "",
      `${erroDepois}${r.stderr ?? ""}${sinal}`,
      naoRodou,
    ),
  );
  if (r.status !== 0) process.exitCode = 1;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  principal().catch((e) => {
    console.error(e instanceof Error ? e.message : e);
    process.exit(1);
  });
}
