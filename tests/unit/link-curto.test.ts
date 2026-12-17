import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import { SLUGS_RESERVADOS, slugReservado } from "@/lib/loja/slugs-reservados";
import { buildPublicProfileUrl } from "@/lib/infra/public-url";
import { migracao } from "../support/schema-brizu";
import { REDIRECIONAMENTOS_LEGADOS } from "@/lib/marketplace/redirecionamentos-legados";

function primeiroNivel(pasta: string): string[] {
  return readdirSync(pasta)
    .map((f) => f.split(".")[0].split("[")[0])
    .filter((n) => n && !n.startsWith("_") && !n.startsWith("$") && /^[a-z0-9-]+$/.test(n));
}

describe("link curto da empresa (brizu.com.br/<slug>)", () => {
  it("toda rota e pasta pública de primeiro nível está reservada", () => {
    const usados = new Set([
      ...primeiroNivel("src/routes"),
      ...primeiroNivel("src/routes/_authenticated"),
      ...primeiroNivel("public"),
    ]);
    const faltando = [...usados].filter((n) => !slugReservado(n));
    expect(faltando).toEqual([]);
  });

  it("o banco recusa exatamente a mesma lista", () => {
    // A migração MAIS RECENTE que recria a constraint é a que vale.
    const ultima = readdirSync("supabase/migrations")
      .filter((f) => f.endsWith(".sql"))
      .sort()
      .filter((f) => migracao(f).includes("ADD CONSTRAINT shops_slug_nao_reservado"))
      .pop()!;
    const sql = migracao(ultima);
    const bloco = sql.match(/ADD CONSTRAINT shops_slug_nao_reservado CHECK \([\s\S]*?\]::text\[\]/);
    expect(bloco).not.toBeNull();
    const doBanco = [...bloco![0].matchAll(/'([a-z0-9-]+)'/g)].map((m) => m[1]);
    expect(doBanco).toEqual([...SLUGS_RESERVADOS]);
  });

  it("nome reservado não vira empresa e o link público é o curto", () => {
    expect(slugReservado("planos")).toBe(true);
    expect(slugReservado(" Login ")).toBe(true);
    expect(slugReservado("studio-da-ana")).toBe(false);
    expect(buildPublicProfileUrl("studio-da-ana")).toMatch(/\/studio-da-ana$/);
    expect(buildPublicProfileUrl("studio-da-ana")).not.toContain("/barbearia/");
    const rota = readFileSync("src/routes/$slug.tsx", "utf8");
    expect(rota).toContain("if (slugReservado(params.slug)) throw notFound();");
    expect(readFileSync("src/routes/barbearia.$slug.tsx", "utf8")).toContain(
      "REDIRECIONAMENTOS_LEGADOS.barbearia(",
    );
    const antigo = REDIRECIONAMENTOS_LEGADOS.barbearia("studio-da-ana") as unknown as {
      options: { to?: string; params?: Record<string, string> };
    };
    expect(antigo.options.to).toBe("/$slug");
    expect(antigo.options.params).toEqual({ slug: "studio-da-ana" });
  });

  it("foto do perfil: empresa de verdade é assinada na pasta da empresa", () => {
    const servidor = readFileSync("src/lib/loja/barber-catalog.server.ts", "utf8");
    expect(servidor).toContain('profile.source_kind === "SHOP" ? daEmpresa : doCatalogo');
    expect(servidor).toContain("signShopAssetPaths([...daEmpresa])");
  });
});
