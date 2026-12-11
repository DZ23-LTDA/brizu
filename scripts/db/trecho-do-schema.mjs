// Extrai do schema inicial do Brizu o SQL de tabelas e funções específicas, para os
// testes que rodam num PostgreSQL 17 descartável com fixtures pequenos.
//
// Antes esses testes aplicavam migrações antigas do Barber. Agora aplicam o código
// que realmente vai para o Brizu: o mesmo texto do schema inicial (formato pg_dump).
import { readFileSync } from "node:fs";

const SCHEMA = "supabase/migrations/20261124000000_brizu_schema_inicial.sql";

function lerSchema() {
  return readFileSync(SCHEMA, "utf8").replace(/\r\n/g, "\n");
}

function blocoFuncao(schema, nome) {
  const marca = `CREATE FUNCTION public.${nome}(`;
  const blocos = [];
  let inicio = schema.indexOf(marca);
  while (inicio >= 0) {
    const resto = schema.slice(inicio);
    const corpo = resto.match(/\n\s*AS (\$[A-Za-z_]*\$)[\s\S]*?\1;\n/);
    if (!corpo || corpo.index === undefined) throw new Error(`corpo de ${nome} não encontrado`);
    // OR REPLACE: alguns fixtures criam uma versão simplificada antes
    blocos.push(
      resto
        .slice(0, corpo.index + corpo[0].length)
        .replace("CREATE FUNCTION", "CREATE OR REPLACE FUNCTION"),
    );
    inicio = schema.indexOf(marca, inicio + marca.length);
  }
  if (!blocos.length) throw new Error(`função public.${nome} não existe no schema inicial`);
  return blocos.join("\n");
}

function linhasDePermissao(schema, trecho) {
  return schema.split("\n").filter((l) => /^(GRANT|REVOKE) /.test(l) && l.includes(trecho));
}

function blocoTabela(schema, nome) {
  const cabecalho = `CREATE TABLE public.${nome} (`;
  const inicio = schema.indexOf(cabecalho);
  if (inicio < 0) throw new Error(`tabela public.${nome} não existe no schema inicial`);
  const partes = [schema.slice(inicio, schema.indexOf("\n);", inicio) + 3)];
  // restrições da própria tabela (chave primária, únicas, checks); chaves estrangeiras
  // ficam de fora porque os fixtures não criam todas as tabelas referenciadas
  const restricoes =
    schema.match(
      new RegExp(`ALTER TABLE ONLY public\\.${nome}\\n    ADD CONSTRAINT [^;]*;`, "g"),
    ) ?? [];
  partes.push(...restricoes.filter((r) => !r.includes("FOREIGN KEY")));
  const indices =
    schema.match(new RegExp(`CREATE (?:UNIQUE )?INDEX \\S+ ON public\\.${nome} [^;]*;`, "g")) ?? [];
  partes.push(...indices);
  if (schema.includes(`ALTER TABLE public.${nome} ENABLE ROW LEVEL SECURITY;`)) {
    partes.push(`ALTER TABLE public.${nome} ENABLE ROW LEVEL SECURITY;`);
  }
  if (schema.includes(`ALTER TABLE public.${nome} FORCE ROW LEVEL SECURITY;`)) {
    partes.push(`ALTER TABLE public.${nome} FORCE ROW LEVEL SECURITY;`);
  }
  partes.push(...linhasDePermissao(schema, `ON TABLE public.${nome} `));
  return partes.join("\n");
}

/**
 * SQL das tabelas e funções pedidas, com as permissões exatas do schema final.
 * @param {{ tabelas?: string[], funcoes?: string[], permissoes?: boolean }} pedido
 */
export function trechoDoSchema({ tabelas = [], funcoes = [], permissoes = true }) {
  const schema = lerSchema();
  const partes = [];
  for (const tabela of tabelas) {
    const sql = blocoTabela(schema, tabela);
    partes.push(
      permissoes
        ? sql
        : sql
            .split("\n")
            .filter((l) => !/^(GRANT|REVOKE) /.test(l))
            .join("\n"),
    );
  }
  for (const funcao of funcoes) {
    partes.push(blocoFuncao(schema, funcao));
    if (permissoes) partes.push(...linhasDePermissao(schema, `FUNCTION public.${funcao}(`));
  }
  return `${partes.join("\n\n")}\n`;
}
