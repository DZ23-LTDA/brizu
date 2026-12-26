#!/usr/bin/env node
/**
 * Gera src/integrations/supabase/types.ts a partir do Supabase LOCAL, sem chave
 * de nuvem: pede ao postgres-meta do PC (contêiner brizu-supabase-meta, o mesmo
 * gerador que o `supabase gen types` usa) os tipos de public e graphql_public.
 *
 *   npm run gen:types:local      (o gen:types antigo continua sendo o da nuvem)
 *
 * Nulidade dos argumentos de função: o Postgres aceita NULL em qualquer
 * argumento, mas o catálogo não diz quais o código pode mandar nulo, e o
 * gerador declara todos como obrigatórios. O arquivo anterior guarda essas
 * correções (`_requested_by: string | null`); este script as reaplica no
 * arquivo novo para cada (função, argumento) que ainda existir. Para marcar um
 * argumento novo como nulo, edite o types.ts e rode o script de novo: a marca
 * fica. Vale o mesmo para o RETORNO escalar (`Returns: string | null`): função
 * que devolve NULL de propósito (ex.: brizu_tentar_trava, null = não pegou a
 * trava) perde o "| null" no gerador e ele é reaplicado daqui.
 */
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";

const META = process.env.BRIZU_META_CONTAINER || "brizu-supabase-meta";
const ARQUIVO = "src/integrations/supabase/types.ts";
const URL =
  "http://localhost:8080/generators/typescript?included_schemas=graphql_public,public&detect_one_to_one_relationships=true";

function gerar() {
  for (let tentativa = 1; tentativa <= 3; tentativa++) {
    const r = spawnSync(
      "docker",
      [
        "exec",
        META,
        "node",
        "-e",
        `fetch(${JSON.stringify(URL)}).then(async r=>{const t=await r.text();if(!r.ok){console.error(r.status,t);process.exit(1)}process.stdout.write(t)})`,
      ],
      { encoding: "utf8", maxBuffer: 256 * 1024 * 1024 },
    );
    if (r.status === 0 && r.stdout.startsWith("export type Json")) return r.stdout;
    console.error(`tentativa ${tentativa}: ${(r.stderr || r.stdout).slice(0, 300)}`);
  }
  throw new Error(`o postgres-meta (${META}) não gerou os tipos`);
}

/** (função, argumento) cujo tipo traz `| null` na seção Functions. */
function argumentosNulos(texto) {
  const nulos = new Set();
  let emFuncoes = false;
  let funcao = null;
  let emArgs = false;
  for (const linha of texto.split("\n")) {
    if (/^ {4}Functions: \{/.test(linha)) emFuncoes = true;
    else if (/^ {4}[A-Za-z]+: \{/.test(linha)) emFuncoes = false;
    if (!emFuncoes) continue;
    const f = linha.match(/^ {6}([a-z_0-9]+):/);
    if (f) funcao = f[1];
    if (/^ {8}Args: \{/.test(linha)) emArgs = true;
    else if (/^ {8}\}/.test(linha)) emArgs = false;
    const a = emArgs && linha.match(/^ {10}([a-z_0-9]+)\??: (.*)$/);
    if (a && funcao && /\| null\b/.test(a[2])) nulos.add(`${funcao}.${a[1]}`);
    const ret = linha.match(/^ {8}Returns: ([^{].*)$/);
    if (ret && funcao && /\| null\b/.test(ret[1])) nulos.add(`${funcao}.<retorno>`);
  }
  return nulos;
}

function aplicarNulos(texto, nulos) {
  let emFuncoes = false;
  let funcao = null;
  let emArgs = false;
  let aplicados = 0;
  const out = texto.split("\n").map((linha) => {
    if (/^ {4}Functions: \{/.test(linha)) emFuncoes = true;
    else if (/^ {4}[A-Za-z]+: \{/.test(linha)) emFuncoes = false;
    if (!emFuncoes) return linha;
    const f = linha.match(/^ {6}([a-z_0-9]+):/);
    if (f) funcao = f[1];
    if (/^ {8}Args: \{/.test(linha)) emArgs = true;
    else if (/^ {8}\}/.test(linha)) emArgs = false;
    const ret = linha.match(/^( {8}Returns: )([^{].*)$/);
    if (ret && funcao && !/\| null\b/.test(ret[2]) && nulos.has(`${funcao}.<retorno>`)) {
      aplicados++;
      return `${ret[1]}${ret[2]} | null`;
    }
    const a = emArgs && linha.match(/^( {10}[a-z_0-9]+\??: )(.*)$/);
    if (a && funcao && !/\| null\b/.test(a[2])) {
      const nome = a[1].trim().replace(/\??:$/, "");
      if (nulos.has(`${funcao}.${nome}`)) {
        aplicados++;
        return `${a[1]}${a[2]} | null`;
      }
    }
    return linha;
  });
  return { texto: out.join("\n"), aplicados };
}

function formatar(caminho) {
  const r = spawnSync("npx", ["--no", "prettier", "--write", caminho], {
    encoding: "utf8",
    shell: process.platform === "win32",
  });
  return r.status === 0;
}

const anterior = readFileSync(ARQUIVO, "utf8");
const nulos = argumentosNulos(anterior);
// o arquivo gerado vem com 2 espaços e sem ponto e vírgula, como o antigo: a
// leitura por recuo funciona antes do prettier
const { texto, aplicados } = aplicarNulos(gerar(), nulos);
writeFileSync(ARQUIVO, texto);
console.log(
  `types.ts gerado do banco local; ${aplicados} de ${nulos.size} argumentos mantidos como "| null"`,
);
if (!formatar(ARQUIVO)) {
  // o arquivo ficou gravado sem o formato do repositório: falha visível
  console.error("prettier indisponível aqui: rode `npx prettier --write " + ARQUIVO + "`");
  process.exit(1);
}
