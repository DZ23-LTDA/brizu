import { readFileSync, readdirSync } from "node:fs";
import { describe, expect, it } from "vitest";

// docs/deploy/pos-voo-migracoes.sql: o passo 1 mostra a permissão do
// is_super_admin linha a linha; o 1b (TRAVA) repete o MESMO cálculo e dá erro
// se algo estiver errado (o psql com ON_ERROR_STOP sai com código != 0).
// O SQL Editor do Supabase não reaproveita consulta entre passos, então o
// cálculo é copiado: este teste impede que as duas cópias divirjam (a trava
// validaria uma regra antiga e daria falso verde).
const sql = readFileSync("docs/deploy/pos-voo-migracoes.sql", "utf8").replace(/\r\n/g, "\n");

function passo1(): string {
  const ini = sql.indexOf("with fn as (");
  const fim = sql.indexOf("\n order by 1;", ini);
  expect(ini).toBeGreaterThan(-1);
  expect(fim).toBeGreaterThan(ini);
  return sql.slice(ini, fim).trim();
}

function subconsultaDaTrava(): string {
  const trava = sql.indexOf("-- 1b) TRAVA");
  expect(trava).toBeGreaterThan(-1);
  const ini = sql.indexOf("from (\n", trava) + "from (\n".length;
  const fim = sql.indexOf("\n  ) passo1;", ini);
  expect(fim).toBeGreaterThan(ini);
  return sql.slice(ini, fim).trim();
}

describe("pós-voo das migrações", () => {
  it("a trava 1b usa exatamente o mesmo cálculo do passo 1", () => {
    expect(subconsultaDaTrava()).toBe(passo1());
  });

  it("nenhuma trava converte um texto fixo: o Postgres o converte antes do CASE e reprova mesmo com tudo certo", () => {
    // o texto precisa ter uma parte calculada: ('BLOQUEADOR x=' || x)::int
    expect(sql.match(/'[^'\n]*'::int\w*/g) ?? []).toEqual([]);
  });

  it("a trava transforma bloqueador em ERRO (não só numa linha false)", () => {
    const trava = sql.slice(sql.indexOf("-- 1b) TRAVA"));
    expect(trava).toMatch(/'BLOQUEADOR is_super_admin: '[\s\S]*\)::int::text/);
    expect(trava).toMatch(/count\(\*\) = 5 and bool_and\(certo\)/);
    // menos de 5 linhas também é erro (o texto do bloqueador nunca fica nulo)
    expect(trava).toMatch(/coalesce\(string_agg\([\s\S]*'esperadas 5 linhas, vieram '/);
  });

  it("nenhuma trava converte um texto fixo: o banco daria erro ao ler a consulta, mesmo com tudo certo", () => {
    expect(sql).not.toMatch(/'::int::text/);
  });

  it("confere os quatro papéis com a expectativa das migrações", () => {
    expect(passo1()).toContain(
      "values ('authenticated', true), ('service_role', true), ('anon', false), ('PUBLIC', false)",
    );
  });
});

// passo 2: índices criados depois do deploy (docs/deploy/indices-pos-deploy.sql)
function passo2(): string {
  const ini = sql.indexOf("with esperado(indice, tabela, definicao) as (");
  const fim = sql.indexOf("\n order by 1;", ini);
  expect(ini).toBeGreaterThan(-1);
  expect(fim).toBeGreaterThan(ini);
  return sql.slice(ini, fim).trim();
}

function subconsultaDaTrava2(): string {
  const trava = sql.indexOf("-- 2b) TRAVA");
  expect(trava).toBeGreaterThan(-1);
  const ini = sql.indexOf("from (\n", trava) + "from (\n".length;
  const fim = sql.indexOf("\n  ) passo2;", ini);
  expect(fim).toBeGreaterThan(ini);
  return sql.slice(ini, fim).trim();
}

describe("pós-voo: índices depois do deploy", () => {
  const indices = readFileSync("docs/deploy/indices-pos-deploy.sql", "utf8").replace(/\r\n/g, "\n");

  it("a trava 2b usa exatamente o mesmo cálculo do passo 2", () => {
    expect(subconsultaDaTrava2()).toBe(passo2());
  });

  it("exige índice existente E válido, e transforma bloqueador em ERRO", () => {
    expect(passo2()).toMatch(
      /coalesce\(existe and na_tabela and valido and pronto and mesma_definicao, false\) as certo/,
    );
    expect(passo2()).toContain("i.indisvalid as valido");
    const trava = sql.slice(sql.indexOf("-- 2b) TRAVA"));
    expect(trava).toMatch(/'BLOQUEADOR índices: '[\s\S]*\)::int::text/);
  });

  it("confere todo índice criado no arquivo pós-deploy, e só com CONCURRENTLY", () => {
    // só o código (os comentários citam CREATE INDEX para explicar)
    const codigo = indices.replace(/--.*$/gm, "");
    const criados = [
      ...codigo.matchAll(
        /CREATE\s+(?:UNIQUE\s+)?INDEX\s+(CONCURRENTLY\s+)?(?:IF\s+NOT\s+EXISTS\s+)?(\w+)/gi,
      ),
    ];
    expect(criados.length).toBeGreaterThan(0);
    for (const [, concorrente, nome] of criados) {
      expect(concorrente?.trim().toUpperCase()).toBe("CONCURRENTLY");
      expect(passo2()).toContain(`('${nome}', `);
    }
    const trava = sql.slice(sql.indexOf("-- 2b) TRAVA"));
    expect(trava).toContain(`count(*) = ${criados.length} and bool_and(certo)`);
    // a definição esperada no pós-voo é a MESMA do arquivo (tabela, colunas e
    // predicado), e entra no "certo"
    expect(passo2()).toMatch(/and mesma_definicao, false\) as certo/);
    // comparação TIPADA: só o prefixo public. sai; nenhum cast é descartado
    expect(passo2()).not.toMatch(/regexp_replace/);
    expect(passo2()).toContain("''completed''::appointment_status");
    for (const m of codigo.matchAll(
      /IF\s+NOT\s+EXISTS\s+(\w+)\s+ON\s+([\w.]+)\s*\(([^)]*)\)\s*WHERE\s+(\w+)\s*=\s*'(\w+)'/gi,
    )) {
      const [, nome, tabela, colunas, coluna, valor] = m;
      const cols = colunas.replace(/\s+/g, " ").trim();
      expect(passo2()).toContain(
        `'CREATE INDEX ${nome} ON ${tabela} USING btree (${cols}) WHERE (${coluna} = ''${valor}''::`,
      );
    }
    // índice sem predicado: a definição esperada termina nas colunas
    const semPredicado = [
      ...codigo.matchAll(/IF\s+NOT\s+EXISTS\s+(\w+)\s+ON\s+([\w.]+)\s*\(([^)]*)\)\s*;/gi),
    ];
    expect(semPredicado.map((m) => m[1])).toContain("comandas_loja_abertura_idx");
    for (const [, nome, tabela, colunas] of semPredicado) {
      const cols = colunas.replace(/\s+/g, " ").trim();
      expect(passo2()).toContain(`'CREATE INDEX ${nome} ON ${tabela} USING btree (${cols})')`);
    }
    expect(codigo).not.toMatch(/\b(BEGIN|START\s+TRANSACTION)\b/i);
  });
});

// passo 200: a definição da visão fila_de_espera é copiada para o passo. Migração que recria a visão muda o texto junto
describe("pós-voo: a visão da fila de espera", () => {
  const semComentario = (texto: string) => texto.replace(/--[^\n]*/g, "").replaceAll('"', "");
  // a mesma limpeza do passo, e o que o Postgres 17 acrescenta quando escreve a visão
  const comoOPostgresEscreve = (texto: string) =>
    texto
      .replace(/\b(public|private|auth|f)\.|\s+|[();]/g, "")
      .replace("SELECTbrizu_em_suporte", "SELECTbrizu_em_suporteASbrizu_em_suporte")
      .replace("THENnotesEND", "THENnotesELSENULL::textEND")
      .replace("SELECTuid", "SELECTuidASuid");
  const definicaoNa = (migracao: string) =>
    [
      ...semComentario(migracao).matchAll(
        /CREATE\s+(?:OR\s+REPLACE\s+)?VIEW\s+(?:public\.)?fila_de_espera\b[^;]*?\bAS\s+(SELECT\b[^;]*);/gi,
      ),
    ].at(-1)?.[1];

  const passo = sql.slice(sql.indexOf("-- 200) TRAVA"), sql.indexOf(") passo200;"));
  const doPasso = [...passo.matchAll(/'((?:SELECTid|CASEWHEN|FROMbarber)[^']*)'/g)]
    .map((m) => m[1])
    .join("");

  const pasta = "supabase/migrations";
  const migracoes = readdirSync(pasta)
    .filter((nome) => nome.endsWith(".sql"))
    .sort()
    .map((nome) => ({ nome, texto: readFileSync(`${pasta}/${nome}`, "utf8") }))
    .filter(({ texto }) => /\bfila_de_espera\b/.test(texto));
  const ultima = migracoes.findLast(({ texto }) => definicaoNa(texto) !== undefined);

  it("o texto do passo é o da última migração que cria a visão", () => {
    expect(ultima).toBeDefined();
    expect(doPasso).toBe(comoOPostgresEscreve(definicaoNa(ultima!.texto)!));
    expect(passo).toMatch(/'g'\)\s+= 'SELECTid,/);
  });

  it("coluna sem GRANT de leitura é acusada: só a observação e o código de chegada ficam de fora", () => {
    expect(passo).toContain(
      "not has_column_privilege('authenticated', a.attrelid, a.attnum, 'SELECT')) as faltam",
    );
    expect([...passo.matchAll(/a\.attname (?:<>|=) '(\w+)'/g)].map((m) => m[1])).toEqual([
      "notes",
      "check_in_token",
    ]);
    expect(passo).toContain("('public.barber_waiting_list'::regclass)) t (tabela)");
  });

  it("nenhuma migração muda, apaga ou cria a visão de um jeito que este teste não lê", () => {
    const porFora = migracoes.filter(
      ({ texto }) =>
        /\b(ALTER|DROP)\s+VIEW\s+(IF\s+EXISTS\s+)?(public\.)?fila_de_espera\b/i.test(
          semComentario(texto),
        ) ||
        (/\bVIEW\s+(public\.)?fila_de_espera\b[^;]*?\bAS\b/i.test(semComentario(texto)) &&
          definicaoNa(texto) === undefined),
    );
    expect(porFora.map(({ nome }) => nome)).toEqual([]);
  });

  it("a visão recriada com OR, sem a máscara ou com outra coluna não bate", () => {
    const certa = definicaoNa(ultima!.texto)!;
    const quebras = [
      `${certa} OR true`,
      certa.replace(/CASE[\s\S]*?END AS notes/, "f.notes"),
      certa.replace("f.updated_at", "f.updated_at, f.notes AS observacao"),
    ];
    for (const quebra of quebras) {
      expect(quebra).not.toBe(certa);
      const recriada = definicaoNa(`CREATE OR REPLACE VIEW public.fila_de_espera AS ${quebra};`)!;
      expect(comoOPostgresEscreve(recriada)).not.toBe(doPasso);
    }
  });
});
