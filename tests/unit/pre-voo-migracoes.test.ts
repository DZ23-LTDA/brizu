/**
 * O pré-voo do deploy (docs/deploy/pre-voo-migracoes.sql) compara uma lista
 * fixa de versões com o histórico do banco. Este teste garante que a lista não
 * fica para trás: toda migração do repositório a partir de 20261124001400 tem
 * de estar nela, e nada fora do repositório pode estar. Garante também que o
 * passo 1 marca como "fica pendente" o mesmo Pix que a 001400 mantém.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const raiz = join(__dirname, "..", "..");
const preVoo = readFileSync(join(raiz, "docs", "deploy", "pre-voo-migracoes.sql"), "utf8");
const pastaMigracoes = join(raiz, "supabase", "migrations");

describe("pré-voo do deploy", () => {
  it("lista exatamente as migrações do repositório a partir de 001400", () => {
    const doRepositorio = readdirSync(pastaMigracoes)
      .map((f) => f.split("_")[0]!)
      .filter((v) => /^\d{14}$/.test(v) && v >= "20261124001400")
      .sort();

    const bloco = /esperadas\(versao\) as \(\s*values([\s\S]*?)\),\s*tem_historico/.exec(
      preVoo,
    )?.[1];
    expect(bloco, "lista 'esperadas' não encontrada no pré-voo").toBeTruthy();
    const noPreVoo = [...bloco!.matchAll(/'(\d{14})'/g)].map((m) => m[1]!).sort();

    expect(noPreVoo).toEqual(doRepositorio);
  });

  it("marca como 'fica pendente' o mesmo Pix que a 001400 mantém (o mais novo)", () => {
    const arquivo = readdirSync(pastaMigracoes).find((f) => f.startsWith("20261124001400_"))!;
    const migracao = readFileSync(join(pastaMigracoes, arquivo), "utf8");
    const criterio = /PARTITION BY shop_id ORDER BY created_at DESC, id DESC/i;
    expect(migracao).toMatch(criterio);
    expect(migracao).toMatch(/WHERE c\.id = o\.id AND o\.n > 1/);
    expect(preVoo).toMatch(
      /partition by p\.shop_id order by p\.created_at desc, p\.id desc\) = 1\s+as fica_pendente/i,
    );
  });
});
