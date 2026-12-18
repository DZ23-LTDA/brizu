#!/usr/bin/env node
/**
 * Procura a senha da equipe de teste nos artefatos do Playwright: todo arquivo
 * das pastas dadas (test-results, playwright-report) e, dentro delas, o conteúdo
 * de cada trace.zip, descompactado.
 *
 *   E2E_DONA_SENHA=... node scripts/e2e/conferir-trace-sem-senha.mjs E2E_DONA_SENHA test-results playwright-report
 *   node scripts/e2e/conferir-trace-sem-senha.mjs --sem-trace SENHA_ERRADA test-results relatorio
 *
 * O primeiro argumento é o NOME da variável com a senha (o valor nunca é
 * impresso). Procura a senha inteira, os 16 primeiros e os 16 últimos
 * caracteres, a senha em UTF-16, escapada (URL/JSON) e em base64 (nos três
 * alinhamentos). Sai 0 só se houver pelo menos um trace.zip
 * e nenhuma ocorrência; sai 1 se achar a senha ou se não houver trace (prova
 * vazia); sai 2 se faltar a senha ou a ferramenta de descompactar. Com
 * --sem-trace (testes que rodam sem trace de propósito, como o do próprio
 * formulário), basta haver algum arquivo conferido.
 */
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";

const argumentos = process.argv.slice(2);
const semTrace = argumentos[0] === "--sem-trace";
const [nomeDaVariavel, ...pastas] = semTrace ? argumentos.slice(1) : argumentos;
const senha = nomeDaVariavel ? process.env[nomeDaVariavel] : undefined;
if (!nomeDaVariavel || !senha || senha.length < 16 || pastas.length === 0) {
  console.error(
    "uso: [--sem-trace] <NOME_DA_VARIAVEL_COM_A_SENHA> <pasta> [pasta...] (a senha precisa ter 16 ou mais caracteres)",
  );
  process.exit(2);
}

// o miolo do base64 de um texto começando em cada um dos 3 alinhamentos: um
// base64 de qualquer conteúdo que traga a senha contém um destes trechos (as
// pontas dependem do byte vizinho e ficam de fora)
const miolosBase64 = [0, 1, 2].map((desvio) => {
  const b64 = Buffer.from(senha.slice(desvio)).toString("base64");
  return b64.slice(4, b64.length - 4);
});
const agulhas = [
  ["a senha inteira", Buffer.from(senha)],
  ["o começo da senha", Buffer.from(senha.slice(0, 16))],
  ["o fim da senha", Buffer.from(senha.slice(-16))],
  ["a senha em UTF-16", Buffer.from(senha, "utf16le")],
  ["a senha em URL ou JSON escapado", Buffer.from(encodeURIComponent(senha))],
  ...miolosBase64.map((m, i) => [`a senha em base64 (alinhamento ${i})`, Buffer.from(m)]),
];

function arquivos(pasta) {
  if (!existsSync(pasta)) return [];
  const lista = [];
  for (const nome of readdirSync(pasta)) {
    const caminho = join(pasta, nome);
    if (statSync(caminho).isDirectory()) lista.push(...arquivos(caminho));
    else lista.push(caminho);
  }
  return lista;
}

function descompactar(zip, destino) {
  const tentativas = [
    ["unzip", ["-q", "-o", zip, "-d", destino]],
    ["python3", ["-m", "zipfile", "-e", zip, destino]],
    ["python", ["-m", "zipfile", "-e", zip, destino]],
  ];
  for (const [comando, argumentos] of tentativas) {
    const r = spawnSync(comando, argumentos, { stdio: "ignore" });
    if (!r.error && r.status === 0) return true;
  }
  return false;
}

const achados = [];
let traces = 0;
let conferidos = 0;
const temporarias = [];
function conferir(caminho, rotulo) {
  conferidos += 1;
  const conteudo = readFileSync(caminho);
  for (const [nome, agulha] of agulhas) {
    if (conteudo.includes(agulha)) achados.push(`${rotulo}: ${nome}`);
  }
}

try {
  for (const pasta of pastas) {
    for (const caminho of arquivos(pasta)) {
      conferir(caminho, relative(process.cwd(), caminho));
      if (caminho.endsWith(".zip")) {
        traces += caminho.endsWith("trace.zip") ? 1 : 0;
        const destino = mkdtempSync(join(tmpdir(), "trace-"));
        temporarias.push(destino);
        if (!descompactar(caminho, destino)) {
          console.error(
            `não consegui descompactar ${relative(process.cwd(), caminho)} (unzip ou python)`,
          );
          // sai depois do finally, que apaga o que já foi descompactado (o trace
          // traz os tokens da sessão de teste)
          process.exitCode = 2;
          throw new Error("descompactar");
        }
        for (const dentro of arquivos(destino)) {
          conferir(dentro, `${relative(process.cwd(), caminho)} -> ${relative(destino, dentro)}`);
        }
      }
    }
  }
} catch (erro) {
  if (process.exitCode !== 2) throw erro;
} finally {
  for (const destino of temporarias) rmSync(destino, { recursive: true, force: true });
}
if (process.exitCode === 2) process.exit(2);

console.log(`traces: ${traces}; arquivos conferidos: ${conferidos}`);
if (achados.length) {
  console.log(`SENHA ENCONTRADA em ${achados.length} lugar(es):`);
  for (const achado of achados) console.log(`  ${achado}`);
  process.exit(1);
}
if (semTrace && conferidos === 0) {
  console.log("nenhum arquivo conferido: a prova está vazia");
  process.exit(1);
}
if (!semTrace && traces === 0) {
  console.log(
    "nenhum trace.zip: a prova está vazia (o teste não falhou ou o trace não foi guardado)",
  );
  process.exit(1);
}
console.log("ok: a senha não aparece em nenhum artefato");
