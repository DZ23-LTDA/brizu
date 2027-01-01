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
import { pathToFileURL } from "node:url";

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

/** `Returns: { coluna: tipo ... }`: a função que devolve linhas. */
const RETORNO_EM_LINHAS =
  /([a-z_0-9]+):(\s*\{\s*Args:\s*(?:\{[^{}]*\}|never|Record<[^>]*>)\s*;?\s*Returns:\s*\{)([^{}]*)(\})/g;

/**
 * (função, argumento) e (função.<retorno>) cujo tipo traz `| null` na seção
 * Functions do types.ts atual. Agnóstico ao formato: lê tanto a função expandida
 * em várias linhas quanto a que o prettier colapsou numa linha só
 * (`nome: { Args: { ... }; Returns: ... }`). O parser por recuo de linha, que
 * havia antes, perdia a curadoria `| null` de toda função colapsada — e cada
 * regeneração perdia mais, deixando o tsc vermelho em quem passava null.
 * Args/Returns gerados não têm chaves aninhadas em tipos escalares/arrays, por
 * isso [^{}] casa o conteúdo de cada bloco. Retorno em linhas (`Returns: { coluna: tipo }[]`)
 * guarda a marca por coluna: `função.<retorno>.coluna`.
 */
export function argumentosNulos(texto) {
  const nulos = new Set();
  for (const m of texto.matchAll(/([a-z_0-9]+):\s*\{\s*Args:\s*\{([^{}]*)\}/g)) {
    const funcao = m[1];
    // o types.ts versionado separa os argumentos só pela quebra de linha, sem ponto e vírgula
    for (const parte of m[2].split(/[;\n]/)) {
      const a = parte.match(/^\s*([a-z_0-9]+)\??:\s*(.+?)\s*$/);
      if (a && /\| null\b/.test(a[2])) nulos.add(`${funcao}.${a[1]}`);
    }
  }
  for (const m of texto.matchAll(
    /([a-z_0-9]+):\s*\{\s*Args:\s*(?:\{[^{}]*\}|never|Record<[^>]*>)\s*;?\s*Returns:\s*([^\n{};]*)/g,
  )) {
    if (/\| null\b/.test(m[2])) nulos.add(`${m[1]}.<retorno>`);
  }
  for (const m of texto.matchAll(RETORNO_EM_LINHAS)) {
    for (const parte of m[3].split(/[;\n]/)) {
      const c = parte.match(/^\s*([a-z_0-9]+)\??:\s*(.+?)\s*$/);
      if (c && /\| null\b/.test(c[2])) nulos.add(`${m[1]}.<retorno>.${c[1]}`);
    }
  }
  return nulos;
}

/**
 * Reconstrói cada "nome: { Args: { ... } }" a partir dos grupos capturados, em
 * vez de depender do recuo linha a linha: o postgres-meta gera os Args numa
 * linha só ("Args: { _a: string; _b: string }"), que o parser antigo não casava.
 */
export function aplicarNulos(texto, nulos) {
  let aplicados = 0;
  const marcar = (campos, chave) =>
    campos.replace(
      /([a-z_0-9]+)(\??):(\s*)([^;\n]+?)(\s*)(?=[;\n]|$)/g,
      (seg, nome, opt, sp, tipo, tail) =>
        nulos.has(`${chave}.${nome}`) && !/\|\s*null\b/.test(tipo)
          ? ((aplicados += 1), `${nome}${opt}:${sp}${tipo} | null${tail}`)
          : seg,
    );
  let out = texto.replace(
    /([a-z_0-9]+):(\s*\{\s*Args:\s*\{)([^{}]*)(\})/g,
    (todo, funcao, abre, args, fecha) => `${funcao}:${abre}${marcar(args, funcao)}${fecha}`,
  );
  out = out.replace(
    RETORNO_EM_LINHAS,
    (todo, funcao, abre, colunas, fecha) =>
      `${funcao}:${abre}${marcar(colunas, `${funcao}.<retorno>`)}${fecha}`,
  );
  out = out.replace(
    /([a-z_0-9]+):(\s*\{\s*Args:\s*(?:\{[^{}]*\}|never|Record<[^>]*>)\s*;?\s*Returns:\s*)([^\n{};]*)/g,
    (todo, funcao, meio, ret) =>
      nulos.has(`${funcao}.<retorno>`) && ret.trim() !== "" && !/\|\s*null\b/.test(ret)
        ? ((aplicados += 1), `${funcao}:${meio}${ret.replace(/\s*$/, (fim) => ` | null${fim}`)}`)
        : todo,
  );
  return { texto: out, aplicados };
}

function formatar(caminho) {
  const r = spawnSync("npx", ["--no", "prettier", "--write", caminho], {
    encoding: "utf8",
    shell: process.platform === "win32",
  });
  return r.status === 0;
}

// Só gera quando rodado direto (node scripts/gerar-tipos-supabase.mjs). Importar o
// módulo (p.ex. no teste de argumentosNulos/aplicarNulos) não lê nem escreve o types.ts
// nem chama o docker.
function main() {
  const anterior = readFileSync(ARQUIVO, "utf8");
  const nulos = argumentosNulos(anterior);
  // argumentosNulos/aplicarNulos são agnósticos ao formato: tanto o types.ts versionado
  // (que o prettier pode ter colapsado numa linha) quanto o gerado (Args numa linha só).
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
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
