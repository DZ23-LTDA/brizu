/**
 * O dado interno do estabelecimento (CNPJ, razão social, e-mail, controle da
 * cobrança, suspensão, origem do cadastro) não passa pela sessão da pessoa. A
 * 20261124003595 tira o SELECT dessas colunas: uma leitura que cite uma delas,
 * ou a linha inteira, falha por completo e derruba a tela.
 */
import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const MIGRACAO = "supabase/migrations/20261124003595_brizu_dados_internos_do_estabelecimento.sql";
const lista = /v_fechadas constant text\[\] := ARRAY\[([\s\S]*?)\];/.exec(
  readFileSync(MIGRACAO, "utf8"),
)![1]!;
const FECHADAS = [...lista.replace(/--.*$/gm, "").matchAll(/'(\w+)'/g)].map((m) => m[1]!);
const CITA_FECHADA = new RegExp(`\\b(${FECHADAS.join("|")})\\b`);

/** As leituras de `shops` de um texto: quem lê e o que pede (a constante vira o texto dela). */
function leituras(texto: string) {
  const constantes = new Map(
    [...texto.matchAll(/const (\w+) =((?:\s*"[^"]*"\s*\+?)+)/g)].map((m) => [m[1]!, m[2]!]),
  );
  const diretas = [
    ...texto.matchAll(/([\w.]+)\s*\.from\(\s*["']shops["'][^)]*\)([^;]*?\.select\(([^)]*)\))?/g),
  ].map((m) => {
    const pedido = (m[3] ?? "").trim().replace(/,$/, "");
    return { quem: m[1]!, colunas: constantes.get(pedido) ?? pedido };
  });
  const embutidas = [...texto.matchAll(/\bshops(?:!\w+)*\(([^)]*)\)/g)].map((m) => ({
    quem: "embutida",
    colunas: m[1]!,
  }));
  return [...diretas, ...embutidas];
}
const ruim = (l: { quem: string; colunas: string }) =>
  !/admin$/i.test(l.quem) && (CITA_FECHADA.test(l.colunas) || l.colunas.includes("*"));

describe("leituras do estabelecimento no app", () => {
  it("nenhuma leitura fora da chave de serviço pede dado interno nem a linha inteira", () => {
    expect(FECHADAS).toHaveLength(17);
    const achadas = readdirSync("src", { recursive: true, encoding: "utf8" })
      .map((a) => `src/${a.replaceAll("\\", "/")}`)
      .filter((a) => /\.tsx?$/.test(a) && a !== "src/integrations/supabase/types.ts")
      .flatMap((arquivo) =>
        leituras(readFileSync(arquivo, "utf8")).map((l) => ({ arquivo, ...l })),
      );
    // piso: a varredura enxerga as leituras que existem hoje, e o que o painel pede
    expect(achadas.filter((l) => !/admin$/i.test(l.quem)).length).toBeGreaterThan(35);
    expect(achadas.find((l) => l.arquivo.endsWith("use-current-shop.ts"))?.colunas).toMatch(
      /owner_id[\s\S]*bookings_enabled/,
    );
    expect(achadas.filter(ruim)).toEqual([]);
  });

  it("contraprova: a leitura antiga do painel, a embutida e o asterisco seriam pegos", () => {
    const painel =
      'const COLUNAS =\n  "id, name, " +\n  "source, import_id";\nsupabase.from("shops").select(COLUNAS)';
    const embutida = 'supabase.from("x").select("id, shops(name, cnpj)")';
    const inteira = 'supabase\n  .from("shops")\n  .select("*")';
    const servidor = 'supabaseAdmin.from("shops").select("cnpj")';
    expect(leituras(painel).filter(ruim)).toHaveLength(1);
    expect(leituras(embutida).filter(ruim)).toHaveLength(1);
    expect(leituras(inteira).filter(ruim)).toHaveLength(1);
    expect(leituras(servidor).filter(ruim)).toEqual([]);
  });

  it("o tipo Shop deixa de fora exatamente as colunas fechadas", () => {
    const tipos = readFileSync("src/integrations/supabase/types-helpers.ts", "utf8");
    const uniao = /type ColunaFechadaDoEstabelecimento =([^;]*);/.exec(tipos)![1]!;
    expect([...uniao.matchAll(/"(\w+)"/g)].map((m) => m[1]).sort()).toEqual([...FECHADAS].sort());
  });
});
