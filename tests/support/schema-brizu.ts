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
  if (!blocos.length) throw new Error(`função ${nomeQualificado} não existe no schema inicial`);
  return blocos.join("\n");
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
