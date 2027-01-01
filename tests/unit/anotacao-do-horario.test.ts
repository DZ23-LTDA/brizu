import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * A anotação interna do horário (appointments.notes) não sai pela API (roteiro, item 1.200).
 * Com a permissão por coluna, um pedido de `notes` ou de `*` com a sessão da pessoa volta como erro e
 * derruba a tela inteira: aqui se confere que nenhuma tela pede, e só o servidor lê.
 */

/** Leem com a chave de serviço, que continua com a coluna. */
const SO_NO_SERVIDOR = ["src/lib/google/google-calendar.server.ts"];

function arquivos(pasta: string): string[] {
  return readdirSync(pasta, { withFileTypes: true }).flatMap((e) => {
    const caminho = `${pasta}/${e.name}`;
    if (e.isDirectory()) return arquivos(caminho);
    return /\.tsx?$/.test(e.name) && e.name !== "types.ts" ? [caminho] : [];
  });
}

/**
 * O texto da constante do mesmo arquivo, seguindo nome por nome. O que não dá para ler aqui (importado,
 * parâmetro, conta) vale `*` de propósito: reprova até a lista de colunas ficar escrita no arquivo.
 */
function textoDe(nome: string, codigo: string, jaVistos: string[] = []): string {
  const valor = codigo.match(new RegExp(`const ${nome}\\b[^=]*=\\s*([\\s\\S]*?);`))?.[1]?.trim();
  if (!valor || jaVistos.includes(nome)) return "*";
  const vistos = [...jaVistos, nome];
  if (/^\w+$/.test(valor)) return textoDe(valor, codigo, vistos);
  if (!/["'`]/.test(valor)) return "*";
  return valor.replace(/\$\{(\w+)\}/g, (_, n: string) => textoDe(n, codigo, vistos));
}

function resolver(expressao: string, codigo: string): string {
  if (/^\w+$/.test(expressao)) return textoDe(expressao, codigo);
  // colunas de outra tabela embutida não são do horário; as de appointments(...) são vistas à parte
  const doHorario = expressao.replace(/\w+(?:!\w+)*\([^()]*\)/g, "");
  return doHorario.replace(/\$\{([^}]*)\}/g, (_, n: string) =>
    /^\w+$/.test(n) ? textoDe(n, codigo) : "*",
  );
}

function pedeAAnotacao(codigo: string): boolean {
  const proibido = (colunas: string) => /\*|\bnotes\b/.test(colunas);
  const embutidos = [...codigo.matchAll(/\bappointments(?:!\w+)*\s*\(([^)]*)\)/g)];
  if (embutidos.some((m) => proibido(m[1]))) return true;
  return [...codigo.matchAll(/\.from\(\s*["'`]appointments["'`][^)]*\)/g)].some((m) => {
    const cadeia = codigo.slice(m.index + m[0].length).split(/;\s*\n|\.from\(/)[0];
    const selecoes = [
      ...cadeia.matchAll(/\.select\(\s*("[^"]*"|'[^']*'|`[^`]*`|\w+)?\s*([,)])?/g),
    ].map(([, colunas, fim]) => (colunas && fim ? resolver(colunas, codigo) : "*"));
    const filtros = /\.(eq|neq|or|order|like|ilike|is|not|in|filter|match)\([^)]*\bnotes\b/;
    return selecoes.some(proibido) || filtros.test(cadeia);
  });
}

describe("a anotação do horário só no servidor", () => {
  it("nenhum código fora do servidor pede appointments.notes, * ou a linha inteira", () => {
    const quemPede = arquivos("src").filter((a) => pedeAAnotacao(readFileSync(a, "utf8")));
    expect(quemPede).toEqual(SO_NO_SERVIDOR);
  });

  it.each([
    [`db.from("appointments").select("id,notes").eq("id", x);\n`],
    [`db.from("appointments").select("*");\n`],
    [`db.from("appointments").insert(x).select();\n`],
    [`db\n  .from("appointments")\n  .select(\n    "id, notes",\n  )\n  .eq("id", x);\n`],
    [`db.from("appointments").update(x).eq("id", y).select("notes");\n`],
    [`const COLS = "id, notes";\ndb.from("appointments").select(COLS);\n`],
    [`const COLS = ["id", "notes"].join(",");\ndb.from("appointments").select(COLS);\n`],
    [`import { COLS } from "./colunas";\ndb.from("appointments").select(COLS);\n`],
    ["const BASE = 'id, notes';\ndb.from('appointments').select(`${BASE}, shop_id`);\n"],
    ['import { COLS } from "./colunas";\ndb.from("appointments").select(`${COLS}, shop_id`);\n'],
    ['const A = "id, notes";\nconst B = A;\ndb.from("appointments").select(`${B}`);\n'],
    ['const A = "id, notes";\nconst B = `${A}, shop_id`;\ndb.from("appointments").select(B);\n'],
    [`db.from("appointments").select(COLS as never);\n`],
    [`db.from("appointments").select("id," + extra);\n`],
    [`db.from("clients").select("id, appointments(*)");\n`],
    [`db.from("appointments").select("id").order("notes");\n`],
  ])("a conferência enxerga %j", (codigo) => {
    expect(pedeAAnotacao(codigo)).toBe(true);
  });

  it.each([
    [
      `db.from("appointments").select("id");\ndb.from("barber_waiting_list").select("id, notes");\n`,
    ],
    [
      "const BASE = 'id, price';\ndb.from('appointments').select(`${BASE}, client:clients(${cliente})`);\n",
    ],
    [`db.from("appointments").select("id", { count: "exact" });\n`],
  ])("não confunde %j com a anotação do horário", (codigo) => {
    expect(pedeAAnotacao(codigo)).toBe(false);
  });

  it("coluna criada depois da 003460 vem com a permissão de leitura na mesma migração", () => {
    const pasta = "supabase/migrations";
    const semPermissao = readdirSync(pasta)
      .filter((f) => f > "20261124003461")
      .flatMap((f) => {
        const sql = readFileSync(join(pasta, f), "utf8");
        const cria =
          /ALTER TABLE\s+(?:IF EXISTS\s+)?(?:ONLY\s+)?public\.appointments\b[^;]*?\bADD COLUMN\b/i;
        const permite =
          /GRANT SELECT\s*\([^)]*\)\s*ON\s+(?:TABLE\s+)?public\.appointments\s+TO\s+authenticated/i;
        return cria.test(sql) && !permite.test(sql) ? [f] : [];
      });
    expect(semPermissao).toEqual([]);
  });
});
