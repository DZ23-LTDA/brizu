/**
 * R50 lote 4: os prazos de retenção da Sofia que a Política de Privacidade e a
 * página de saúde mostram (src/lib/lgpd/prazos-da-sofia.ts) são os mesmos da
 * tabela que a migração 20261124002990 grava em private.brizu_retencao_sofia.
 * Um prazo trocado de um lado só quebra aqui (teste de quebra conferido).
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { PRAZOS_DA_SOFIA, prazoEmPalavras, prazosAgrupados } from "@/lib/lgpd/prazos-da-sofia";

const raiz = join(__dirname, "..", "..");
const ler = (caminho: string) => readFileSync(join(raiz, caminho), "utf8");

/** O par (item, dias) de cada linha do VALUES do UPDATE da migração. */
function prazosDaMigracao(): Map<string, number> {
  const sql = ler("supabase/migrations/20261124002990_brizu_prazos_de_retencao_da_sofia.sql");
  const valores = /FROM \(VALUES([\s\S]*?)\) AS p\(item, dias\)/.exec(sql)?.[1];
  expect(valores, "VALUES do UPDATE não encontrado na 2990").toBeTruthy();
  return new Map(
    [...valores!.matchAll(/\('([a-z_]+)', (\d+)\)/g)].map((m) => [m[1]!, Number(m[2])]),
  );
}

describe("prazos de retenção da Sofia (R50 lote 4)", () => {
  it("a lista da página tem os mesmos 14 itens e prazos da migração 2990", () => {
    const migracao = prazosDaMigracao();
    expect(migracao.size).toBe(14);
    expect(new Map(PRAZOS_DA_SOFIA.map((p) => [p.item, p.dias]))).toEqual(migracao);
  });

  it("a guarda da migração confere os mesmos prazos do UPDATE", () => {
    const sql = ler("supabase/migrations/20261124002990_brizu_prazos_de_retencao_da_sofia.sql");
    const guarda = /v_esperado text\[\] := ARRAY\[([\s\S]*?)\];/.exec(sql)?.[1];
    expect(guarda, "lista da guarda não encontrada").toBeTruthy();
    const daGuarda = [...guarda!.matchAll(/'([a-z_]+):(\d+)'/g)].map((m) => `${m[1]}:${m[2]}`);
    const doUpdate = [...prazosDaMigracao()].map(([i, d]) => `${i}:${d}`).sort();
    expect(daGuarda).toEqual(doUpdate);
  });

  it("os itens são os que a tabela do banco aceita (CHECK da 20261124002960)", () => {
    const sql = ler("supabase/migrations/20261124002960_brizu_idade_e_limpeza_da_sofia.sql");
    const check = /item text PRIMARY KEY CHECK \(item IN \(([\s\S]*?)\)\)/.exec(sql)?.[1];
    expect(check).toBeTruthy();
    const doBanco = [...check!.matchAll(/'([a-z_]+)'/g)].map((m) => m[1]).sort();
    expect(PRAZOS_DA_SOFIA.map((p) => p.item).sort()).toEqual(doBanco);
  });

  it("a política agrupa por prazo, do menor para o maior, sem repetir nem perder item", () => {
    const grupos = prazosAgrupados();
    expect(grupos.map((g) => prazoEmPalavras(g.dias))).toEqual([
      "7 dias",
      "30 dias",
      "3 meses",
      "6 meses",
      "1 ano",
    ]);
    expect(grupos.flatMap((g) => g.itens.map((i) => i.item)).sort()).toEqual(
      PRAZOS_DA_SOFIA.map((p) => p.item).sort(),
    );
    for (const g of grupos) expect(g.itens.every((i) => i.dias === g.dias)).toBe(true);
  });

  it("prazo em palavras: dias, meses e o ano", () => {
    expect(prazoEmPalavras(1)).toBe("1 dia");
    expect(prazoEmPalavras(7)).toBe("7 dias");
    expect(prazoEmPalavras(30)).toBe("30 dias");
    expect(prazoEmPalavras(90)).toBe("3 meses");
    expect(prazoEmPalavras(180)).toBe("6 meses");
    expect(prazoEmPalavras(365)).toBe("1 ano");
  });

  it("a seção 6 da política vem da lista (sem prazo escrito à mão) e fala da exclusão", () => {
    const pagina = ler("src/routes/politica.tsx");
    const secao6 = pagina.slice(
      pagina.indexOf("<h2>6. Retenção</h2>"),
      pagina.indexOf("<h2>7. Cookies</h2>"),
    );
    expect(secao6).toContain("prazosAgrupados()");
    expect(secao6).toContain("prazoEmPalavras(grupo.dias)");
    expect(secao6).not.toMatch(/\b\d+\s*(dias|meses|ano)\b/);
    expect(secao6).toContain("Excluir minha conta");
    expect(secao6).toContain("Seus dados nas lojas");
    expect(secao6).not.toContain("pelo tempo necessário ao cumprimento das finalidades");
  });

  it("todo item tem nome para a saúde e texto para o cliente, sem nome de tabela", () => {
    for (const p of PRAZOS_DA_SOFIA) {
      expect(p.nome.trim()).not.toBe("");
      expect(p.paraOCliente.trim()).not.toBe("");
      expect(p.paraOCliente).not.toMatch(/_|sofia_|payload/);
    }
  });
});
