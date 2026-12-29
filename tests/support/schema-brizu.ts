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

const lidas = new Map<string, string>();

/** Texto de uma migração do Brizu pelo nome do arquivo (lido uma vez). */
export function migracao(arquivo: string): string {
  let texto = lidas.get(arquivo);
  if (texto === undefined) {
    texto = readFileSync(join(PASTA, arquivo), "utf8");
    lidas.set(arquivo, texto);
  }
  return texto;
}

const semComentarios = new Map<string, string>();

/** O schema inicial (estrutura completa da produção). */
export const SCHEMA_INICIAL = migracao("20261124000000_brizu_schema_inicial.sql");

/** Todas as migrações juntas, na ordem: o estado final do banco do Brizu. */
export const SCHEMA_BRIZU = MIGRACOES.map(migracao).join("\n");

/** Junta espaços e quebras de linha, para comparar sem depender de formatação. */
export function compacto(texto: string): string {
  return texto.replace(/\s+/g, " ").trim();
}

/**
 * Bloco `CREATE FUNCTION <nome>(...) ... AS $x$ ... $x$;` vigente.
 * Se houver sobrecargas, devolve todas juntas.
 */
export function funcao(nomeQualificado: string): string {
  return blocosDaFuncao(nomeQualificado).join("\n");
}

/** Os blocos vigentes de uma função, um por sobrecarga. */
export function blocosDaFuncao(nomeQualificado: string): string[] {
  return [...vigentesDaFuncao(nomeQualificado, POSTERIORES.length, 0).values()];
}

const POSTERIORES = MIGRACOES.filter((m) => m !== "20261124000000_brizu_schema_inicial.sql").map(
  migracao,
);

/** Assinatura -> bloco em vigor logo antes da posição `pos` da migração `ate` (índice em POSTERIORES). */
function vigentesDaFuncao(nomeQualificado: string, ate: number, pos: number): Map<string, string> {
  // Vale a definição VIGENTE: se uma migração posterior recriou a função
  // (`create or replace function`), a última recriação ganha. Antes os testes
  // conferiam a versão MORTA do schema inicial de funções já substituídas.
  // `DROP FUNCTION` também conta: a sobrecarga apagada sai (e só volta se uma
  // migração seguinte a recriar). Eventos na ordem das migrações e do texto.
  const eventos = POSTERIORES.slice(0, ate + 1).flatMap((texto, i) =>
    eventosDaMigracao(texto, nomeQualificado)
      .filter((e) => i < ate || e.pos < pos)
      .map((e) => (e.chega ? { pos: e.pos, bloco: blocoQueChega(nomeQualificado, e, i) } : e)),
  );
  const posteriores = eventos.flatMap((e) => (e.bloco ? [e.bloco] : []));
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
  for (const b of blocos) porAssinatura.set(assinatura(b), b);
  aplicarEventos(nomeQualificado, porAssinatura, eventos);
  if (!porAssinatura.size) {
    throw new Error(`função ${nomeQualificado} foi apagada por uma migração`);
  }
  return porAssinatura;
}

/** O bloco que `ALTER FUNCTION ... SET SCHEMA` traz de outro esquema, já com o nome novo. */
function blocoQueChega(nome: string, { chega, pos }: Evento, i: number): string {
  const bloco = vigentesDaFuncao(chega!.de, i, pos).get(chega!.assinatura);
  if (!bloco) throw new Error(`${chega!.de}(${chega!.assinatura}) não existia para virar ${nome}`);
  return bloco.replace(/(\b(?:function|procedure)\s+)[\w.]+/i, `$1${nome}`);
}

/**
 * O bloco partido no trecho. O fim de uma lista de colunas ou de parâmetros vale também como o
 * pg_get_functiondef o escreve (`x integer DEFAULT NULL::integer)`), que é o que a migração cita, e a
 * função escrita à mão traz `x integer DEFAULT NULL` e o parêntese na linha seguinte.
 */
function partesDaTroca(bloco: string | undefined, de: string): string[] {
  if (bloco === undefined) return [];
  const partes = bloco.split(de);
  if (partes.length > 1 || !de.endsWith(")")) return partes;
  const escapado = de
    .slice(0, -1)
    .replace(/\bNULL::[\w ]+$/, "NULL")
    .replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  // só no cabeçalho: no corpo, o banco compara com o texto exato
  const corpo = bloco.search(/\$[A-Za-z0-9_]*\$/);
  const cabeca = bloco.slice(0, corpo).split(new RegExp(`${escapado}\\s*\\)`));
  return [...cabeca.slice(0, -1), cabeca.at(-1) + bloco.slice(corpo)];
}

/** Aplica os eventos em `vigentes` (assinatura -> bloco), na ordem, e o devolve. */
export function aplicarEventos(
  nome: string,
  vigentes: Map<string, string>,
  eventos: Evento[],
): Map<string, string> {
  for (const e of eventos) {
    if (e.bloco) vigentes.set(assinatura(e.bloco), e.bloco);
    else if (e.troca) {
      // a regra da migração: a contagem do trecho na definição em vigor tem de ser exata
      const partes = partesDaTroca(vigentes.get(e.troca.assinatura), e.troca.de);
      if (partes.length !== e.troca.vezes + 1) {
        throw new Error(
          `trecho não encontrado ${e.troca.vezes} vez(es) em ${nome}(${e.troca.assinatura}): ${e.troca.de}`,
        );
      }
      // troca que muda os parâmetros cria outra sobrecarga, como no banco; a antiga só sai com o DROP
      const nova = partes.join(e.troca.para);
      // trocar_retorno: DROP antes do CREATE
      if (e.troca.comDrop) vigentes.delete(e.troca.assinatura);
      const mesma = vigentes.get(assinatura(nova));
      if (mesma !== undefined && saida(mesma) !== saida(nova)) {
        throw new Error(`o Postgres não troca o retorno de ${nome}(${assinatura(nova)}) sem DROP`);
      }
      vigentes.set(assinatura(nova), nova);
    } else if (e.apaga === null) vigentes.clear();
    else if (e.apaga !== undefined) vigentes.delete(e.apaga);
  }
  return vigentes;
}

/**
 * Atributos de segurança de um bloco de função (fora do corpo): SECURITY
 * DEFINER e o search_path fixado, normalizado ("public, pg_temp" ->
 * "public,pg_temp"; sem SET -> null).
 */
export function atributosDaFuncao(bloco: string): { definer: boolean; searchPath: string | null } {
  const fora = bloco.replace(/(\$[A-Za-z0-9_]*\$)[\s\S]*?\1/g, " ");
  const sp = fora.match(
    /\bset\s+search_path\s*(?:to|=)\s*([\s\S]*?)(?=\s+(?:as|language|security|stable|immutable|volatile|strict|called|returns|cost|rows|parallel|leakproof|set)\b|\s*;|$)/i,
  );
  return {
    definer: /\bsecurity\s+definer\b/i.test(fora),
    searchPath: sp ? normalizarSearchPath(sp[1] ?? "") : null,
  };
}

export function normalizarSearchPath(valor: string): string {
  return valor
    .replace(/["']/g, "")
    .split(",")
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean)
    .join(",");
}

/** O que a função devolve: os parâmetros OUT e o RETURNS. */
function saida(bloco: string): string {
  const cabeca = bloco.split(/\$[A-Za-z0-9_]*\$/)[0]!.replace(/\s+/g, " ");
  const retorno = cabeca.match(
    /\breturns (.*?)(?= (?:as|language|security|stable|immutable|volatile|strict|called|cost|rows|parallel|leakproof|set)\b|$)/i,
  );
  const parametros = [...cabeca.matchAll(/[(,] ?((?:in)?out [^,)]*)/gi)].map((m) => m[1]);
  return [...parametros, retorno?.[1]].join(";").toLowerCase().trim();
}

/**
 * Assinatura normalizada (tipos dos argumentos, sem nomes, modos nem DEFAULT).
 * Parâmetro OUT fica fora: no Postgres ele não distingue uma sobrecarga da outra.
 * Os nomes longos viram a forma curta ANTES de pegar a última palavra
 * (`timestamp with time zone` -> timestamptz, `timestamp without time zone` ->
 * timestamp), e os modificadores entre parênteses saem (`numeric(10,2)` ->
 * numeric), para o DROP FUNCTION (que costuma usar o curto) achar a sobrecarga.
 */
export function assinatura(bloco: string): string {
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
  return (
    bloco
      .slice(ini + 1, fim)
      // modificadores de tipo (numeric(10,2), varchar(20)) antes do split por vírgula
      .replace(/\([^()]*\)/g, "")
      .split(",")
      .filter((a) => !/^\s*out\s/i.test(a))
      .map((a) => {
        const tipo = a
          .replace(/\bdefault\b[\s\S]*$/i, "")
          .replace(/=[\s\S]*$/, "")
          .toLowerCase()
          // tipo qualificado pelo esquema (public.app_role) = o mesmo sem esquema
          .replace(/\b(?:public|pg_catalog)\./g, "")
          .replace(/\btimestamp\s+with\s+time\s+zone\b/g, "timestamptz")
          .replace(/\btimestamp\s+without\s+time\s+zone\b/g, "timestamp")
          .replace(/\btime\s+with\s+time\s+zone\b/g, "timetz")
          .replace(/\btime\s+without\s+time\s+zone\b/g, "time")
          .replace(/\bcharacter\s+varying\b/g, "varchar")
          .replace(/\bdouble\s+precision\b/g, "float8")
          .trim()
          .split(/\s+/)
          .slice(-1)[0];
        return APELIDOS[tipo ?? ""] ?? tipo ?? "";
      })
      .join(",")
  );
}

/** Apelidos curtos do Postgres, para um nome só por tipo. */
const APELIDOS: Record<string, string> = {
  int: "integer",
  int4: "integer",
  int8: "bigint",
  int2: "smallint",
  bool: "boolean",
  float4: "real",
  decimal: "numeric",
  character: "char",
  bpchar: "char",
};

type Evento = {
  pos: number;
  bloco?: string;
  apaga?: string | null;
  troca?: { assinatura: string; de: string; para: string; vezes: number; comDrop: boolean };
  chega?: { de: string; assinatura: string };
};

const emComentarioDeBloco = (texto: string, pos: number) =>
  texto.lastIndexOf("/*", pos) > texto.lastIndexOf("*/", pos);

const trocasLidas = new Map<string, (Evento & { nome: string })[]>();

/** As chamadas de pg_temp.trocar de uma migração (lidas uma vez). A que não se entende é erro. */
function trocasDaMigracao(texto: string, semComentario: string): (Evento & { nome: string })[] {
  const guardadas = trocasLidas.get(texto);
  if (guardadas) return guardadas;
  const trocas: (Evento & { nome: string })[] = [];
  const entendidas = new Set<number>();
  // lido do texto original, porque o trecho pode ter comentário; comentada, a chamada não vale
  for (const m of texto.matchAll(TROCA)) {
    if (semComentario[m.index] === " ") continue;
    // dentro de /* */ ela não roda no banco: cai no erro abaixo, em vez de ser aplicada
    if (emComentarioDeBloco(texto, m.index)) continue;
    // marca que o trecho novo não traz: a guarda dependeria do banco, e cai no erro abaixo
    const marca = m.groups?.marca;
    if (marca && !valorDoTexto(m.groups?.para ?? "").includes(valorDoTexto(marca))) continue;
    entendidas.add(m.index + m[0].toLowerCase().indexOf("pg_temp"));
    trocas.push({
      nome: (m.groups?.nome ?? "").toLowerCase(),
      pos: m.index,
      troca: {
        assinatura: assinatura(`x${m.groups?.tipos ?? "()"}`),
        de: valorDoTexto(m.groups?.de ?? ""),
        para: valorDoTexto(m.groups?.para ?? ""),
        vezes: Number(m.groups?.vezes ?? 1),
        comDrop: m.groups?.comDrop !== undefined,
      },
    });
  }
  for (const m of semComentario.matchAll(
    /(?<!\bfunction\s+)"?\bpg_temp"?\s*\.\s*"?trocar(?:_retorno)?"?\s*\(/gi,
  )) {
    if (entendidas.has(m.index)) continue;
    const linha = texto.slice(0, m.index).split("\n").length;
    throw new Error(
      `pg_temp.trocar em forma não lida, linha ${linha}: ${texto.slice(m.index, m.index + 80)}`,
    );
  }
  trocasLidas.set(texto, trocas);
  return trocas;
}

/** Um texto SQL: 'com aspas' ou $x$com cifrão$x$. Usa um grupo a mais, o do marcador. */
const TEXTO_SQL = (marcador: string) =>
  `'(?:[^']|'')*'|(?<${marcador}>\\$[A-Za-z0-9_]*\\$)[\\s\\S]*?\\k<${marcador}>`;

const TROCA = new RegExp(
  `\\bselect\\s+pg_temp\\.trocar(?<comDrop>_retorno)?\\(\\s*'(?<alvo>(?:public\\.)?(?<nome>[\\w.]+)(?<tipos>\\([^']*\\)))'\\s*,` +
    `\\s*(?<de>${TEXTO_SQL("a")})\\s*,\\s*(?<para>${TEXTO_SQL("b")})\\s*(?:,\\s*(?<vezes>\\d+)\\s*)?\\)` +
    // a guarda de reaplicar: só troca se a marca, que o trecho novo traz, ainda não estiver na função
    `(?:\\s*where\\s+strpos\\(pg_get_functiondef\\('\\k<alvo>'::regprocedure\\),\\s*(?<marca>${TEXTO_SQL("c")})\\)\\s*=\\s*0)?\\s*;`,
  "gi",
);

function valorDoTexto(literal: string): string {
  if (literal.startsWith("'")) return literal.slice(1, -1).replaceAll("''", "'");
  const marcador = literal.indexOf("$", 1) + 1;
  return literal.slice(marcador, -marcador);
}

/**
 * Eventos `create [or replace] function <nome>(` e `drop function <nome>` (e os mesmos de `procedure`) de uma
 * migração (com ou sem "public."), na ordem do texto. Vale também a função
 * criada sem "or replace" (depois de um DROP) e a recriada dentro de
 * `EXECUTE $ddl$ ... $ddl$`. O bloco vai até o `;` que fecha o comando, depois
 * do corpo: atributos escritos depois dele (`$$ LANGUAGE sql SECURITY DEFINER
 * SET search_path = ...;`) fazem parte da definição.
 * E `SELECT pg_temp.trocar('<nome>(tipos)', <trecho>, <novo>[, <vezes>]);`, que muda a
 * função a partir da definição em vigor (20261124003311), e `pg_temp.trocar_retorno`, igual, que apaga a função
 * antes de criar, para mudar o que ela devolve (20261124003519). Chamada em outra forma é erro; troca feita
 * sem pg_temp.trocar não é lida aqui, e a paridade do test-db-local.mjs acusa.
 * E `ALTER FUNCTION <esquema>.<nome>(tipos) SET SCHEMA <outro>;`: sai de um nome e chega ao outro.
 */
export function eventosDaMigracao(texto: string, nomeQualificado: string): Evento[] {
  // Para achar DROP, os comentários de linha viram espaços (mesmo tamanho, as
  // posições continuam valendo): um "-- drop function x(...)" que documenta a
  // versão antiga não pode apagar a viva. O CREATE é lido do texto original: o
  // corpo da função guarda os comentários, como o banco.
  let semComentario = semComentarios.get(texto);
  if (semComentario === undefined) {
    semComentario = texto.replace(/--[^\n]*/g, (c) => " ".repeat(c.length));
    semComentarios.set(texto, semComentario);
  }
  const simples = nomeQualificado.replace(/^public\./, "").replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const cria = new RegExp(
    `create\\s+(?:or\\s+replace\\s+)?(?:function|procedure)\\s+(?:public\\.)?${simples}\\s*\\(`,
    "gi",
  );
  // DROP FUNCTION [IF EXISTS] nome(tipos) — sem parênteses, apaga todas as sobrecargas
  const apaga = new RegExp(
    `drop\\s+(?:function|procedure)\\s+(?:if\\s+exists\\s+)?(?:public\\.)?${simples}(?![\\w.])\\s*(\\()?`,
    "gi",
  );
  const eventos: Evento[] = [];
  for (const m of semComentario.matchAll(cria)) {
    const resto = texto.slice(m.index);
    const corpo = resto.match(/\bas\s+(\$[A-Za-z0-9_]*\$)[\s\S]*?\1/i);
    if (corpo && corpo.index !== undefined) {
      const fimDoCorpo = corpo.index + corpo[0].length;
      // até o `;` do comando (dentro de EXECUTE $ddl$, vem depois do `$ddl$`)
      const pontoEVirgula = resto.indexOf(";", fimDoCorpo);
      const fim = pontoEVirgula < 0 ? fimDoCorpo : pontoEVirgula + 1;
      eventos.push({ pos: m.index, bloco: resto.slice(0, fim) });
    }
  }
  for (const m of semComentario.matchAll(apaga)) {
    // com parênteses, a lista vai até o ")" que a fecha (balanceado, em assinatura())
    eventos.push({
      pos: m.index,
      apaga: m[1] ? assinatura(`x${semComentario.slice(m.index + m[0].length - 1)}`) : null,
    });
  }
  const alvo = nomeQualificado.replace(/^public\./, "").toLowerCase();
  const alvoInteiro = alvo.includes(".") ? alvo : `public.${alvo}`;
  for (const m of semComentario.matchAll(
    /\balter\s+function\s+(public|private)\.(\w+)\s*(\([^()]*\))\s*set\s+schema\s+(public|private)\s*;/gi,
  )) {
    if (emComentarioDeBloco(semComentario, m.index)) continue;
    const [, daqui, funcaoMovida, tipos, para] = m.map((x) => x.toLowerCase());
    const de = `${daqui}.${funcaoMovida}`;
    if (de === alvoInteiro) eventos.push({ pos: m.index, apaga: assinatura(`x${tipos}`) });
    if (`${para}.${funcaoMovida}` === alvoInteiro)
      eventos.push({ pos: m.index, chega: { de, assinatura: assinatura(`x${tipos}`) } });
  }
  for (const { nome, ...evento } of trocasDaMigracao(texto, semComentario)) {
    if (nome === alvo) eventos.push(evento);
  }
  return eventos.sort((a, b) => a.pos - b.pos);
}

/**
 * Bloco de definição que começa exatamente com `cabecalho` (ex.: `CREATE VIEW x.y`,
 * `CREATE TABLE public.z (`) e vai até o separador de comentário seguinte do pg_dump.
 */
export function definicao(cabecalho: string): string {
  const inicio = SCHEMA_INICIAL.indexOf(cabecalho);
  if (inicio < 0) throw new Error(`definição não encontrada: ${cabecalho}`);
  // Vale a definição VIGENTE da visão: se uma migração posterior fez
  // `CREATE OR REPLACE VIEW <nome>`, a última recriação ganha (até o `;`).
  const visao = cabecalho.match(/^CREATE VIEW ([\w.]+)/)?.[1];
  if (visao) {
    const nome = visao.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const marca = new RegExp(`create\\s+or\\s+replace\\s+view\\s+${nome}(?![\\w.])`, "gi");
    let ultima: string | undefined;
    for (const m of MIGRACOES.filter((f) => f !== "20261124000000_brizu_schema_inicial.sql")) {
      const texto = migracao(m);
      for (const achado of texto.matchAll(marca)) {
        const fim = texto.indexOf(";", achado.index);
        ultima = texto.slice(achado.index, fim < 0 ? undefined : fim + 1);
      }
    }
    if (ultima) return ultima;
  }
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
