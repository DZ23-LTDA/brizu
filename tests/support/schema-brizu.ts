/**
 * Leitura do schema do Brizu para os testes de contrato do banco.
 *
 * O Brizu começa num schema inicial único (pg_restore do backup da produção) +
 * migrações próprias. Os testes herdados do Barber conferiam o TEXTO de cada
 * migração antiga; aqui eles conferem o RESULTADO FINAL: o código da função como
 * ficou, a política como ficou, a permissão como ficou. O formato é o do pg_dump
 * (ex.: `CREATE FUNCTION`, não `CREATE OR REPLACE FUNCTION`).
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const PASTA = join(process.cwd(), "supabase", "migrations");

/** Nomes das migrações do Brizu, na ordem em que são aplicadas. */
export const MIGRACOES = readdirSync(PASTA)
  .filter((f) => f.endsWith(".sql"))
  .sort();

/** Texto de uma migração do Brizu pelo nome do arquivo. */
export function migracao(arquivo: string): string {
  return readFileSync(join(PASTA, arquivo), "utf8");
}

/** O schema inicial (estrutura completa da produção). */
export const SCHEMA_INICIAL = migracao("20261124000000_brizu_schema_inicial.sql");

/** Todas as migrações juntas, na ordem: o estado final do banco do Brizu. */
export const SCHEMA_BRIZU = MIGRACOES.map(migracao).join("\n");

/** Junta espaços e quebras de linha, para comparar sem depender de formatação. */
export function compacto(texto: string): string {
  return texto.replace(/\s+/g, " ").trim();
}

/**
 * Bloco `CREATE FUNCTION <nome>(...) ... AS $x$ ... $x$;` do schema inicial.
 * Se houver sobrecargas, devolve todas juntas.
 */
export function funcao(nomeQualificado: string): string {
  // Vale a definição VIGENTE: se uma migração posterior recriou a função
  // (`create or replace function`), a última recriação ganha. Antes os testes
  // conferiam a versão MORTA do schema inicial de funções já substituídas.
  const posteriores = MIGRACOES.filter((m) => m !== "20261124000000_brizu_schema_inicial.sql")
    .map(migracao)
    .flatMap((texto) => blocosRecriados(texto, nomeQualificado));
  const blocos: string[] = [];
  const marca = `CREATE FUNCTION ${nomeQualificado}(`;
  let inicio = SCHEMA_INICIAL.indexOf(marca);
  while (inicio >= 0) {
    const resto = SCHEMA_INICIAL.slice(inicio);
    // pg_dump escreve "    AS $$" (com recuo) e fecha com "$$;" no começo da linha
    const corpo = resto.match(/\n\s*AS (\$[A-Za-z_]*\$)[\s\S]*?\1;\n/);
    if (!corpo || corpo.index === undefined) {
      throw new Error(`corpo da função ${nomeQualificado} não encontrado`);
    }
    blocos.push(resto.slice(0, corpo.index + corpo[0].length));
    inicio = SCHEMA_INICIAL.indexOf(marca, inicio + marca.length);
  }
  if (!blocos.length && !posteriores.length) {
    throw new Error(`função ${nomeQualificado} não existe no schema`);
  }
  // por assinatura (lista de argumentos): cada sobrecarga vale a sua última versão;
  // as que nenhuma migração recriou seguem a do schema inicial
  const porAssinatura = new Map<string, string>();
  for (const b of [...blocos, ...posteriores]) porAssinatura.set(assinatura(b), b);
  return [...porAssinatura.values()].join("\n");
}

/** Assinatura normalizada (tipos dos argumentos, sem nomes nem DEFAULT). */
function assinatura(bloco: string): string {
  const ini = bloco.indexOf("(");
  let nivel = 0;
  let fim = ini;
  for (let i = ini; i < bloco.length; i++) {
    if (bloco[i] === "(") nivel++;
    else if (bloco[i] === ")" && --nivel === 0) {
      fim = i;
      break;
    }
  }
  return bloco
    .slice(ini + 1, fim)
    .split(",")
    .map(
      (a) =>
        a
          .replace(/\bdefault\b[\s\S]*$/i, "")
          .replace(/=[\s\S]*$/, "")
          .trim()
          .split(/\s+/)
          .slice(-1)[0]
          ?.toLowerCase() ?? "",
    )
    .join(",");
}

/** Blocos `create or replace function <nome>(` de uma migração (com ou sem "public."). */
function blocosRecriados(texto: string, nomeQualificado: string): string[] {
  const simples = nomeQualificado.replace(/^public\./, "").replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const marca = new RegExp(
    `create\\s+or\\s+replace\\s+function\\s+(?:public\\.)?${simples}\\s*\\(`,
    "gi",
  );
  const achados: string[] = [];
  for (const m of texto.matchAll(marca)) {
    const resto = texto.slice(m.index);
    const corpo = resto.match(/\bas\s+(\$[A-Za-z0-9_]*\$)[\s\S]*?\1\s*;/i);
    if (corpo && corpo.index !== undefined)
      achados.push(resto.slice(0, corpo.index + corpo[0].length));
  }
  return achados;
}

/**
 * Bloco de definição que começa exatamente com `cabecalho` (ex.: `CREATE VIEW x.y`,
 * `CREATE TABLE public.z (`) e vai até o separador de comentário seguinte do pg_dump.
 */
export function definicao(cabecalho: string): string {
  const inicio = SCHEMA_INICIAL.indexOf(cabecalho);
  if (inicio < 0) throw new Error(`definição não encontrada: ${cabecalho}`);
  const fim = SCHEMA_INICIAL.indexOf("\n--\n", inicio);
  return SCHEMA_INICIAL.slice(inicio, fim < 0 ? undefined : fim);
}

/** Comandos `CREATE POLICY` (um por item) de uma tabela, já compactados. */
export function politicas(tabelaQualificada: string): string[] {
  const achadas = SCHEMA_INICIAL.match(/CREATE POLICY [\s\S]*?;\n/g) ?? [];
  return achadas.map(compacto).filter((p) => p.includes(` ON ${tabelaQualificada} `));
}

/** Linhas GRANT/REVOKE do estado final (schema inicial + migrações) que citam o objeto. */
export function permissoes(objetoQualificado: string): string[] {
  return SCHEMA_BRIZU.split("\n")
    .map((l) => l.trim())
    .filter((l) => /^(GRANT|REVOKE) /i.test(l) && l.includes(objetoQualificado));
}
