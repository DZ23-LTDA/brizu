import { describe, expect, it } from "vitest";

import {
  maiorNivel,
  proximaRecompensa,
  situacaoDaRecompensa,
  somarContasPorLoja,
} from "@/lib/cliente/contas-de-fidelidade";

describe("maiorNivel: hierarquia do clube, não ordem alfabética", () => {
  it.each([
    [["gold", "vip"], "vip"],
    [["bronze", "vip"], "vip"],
    // no alfabeto "silver" > "gold": a hierarquia diz o contrário
    [["silver", "gold"], "gold"],
    [["silver", "bronze"], "silver"],
    [[], "bronze"],
  ])("%j -> %s", (niveis, esperado) => {
    expect(maiorNivel(niveis)).toBe(esperado);
  });
});

describe("somarContasPorLoja", () => {
  const conta = (shop_id: string, points: number, cashback_cents: number, tier: string) => ({
    shop_id,
    points,
    cashback_cents,
    tier,
  });

  it("duas fichas na mesma loja viram uma conta: saldos somados e o maior nível", () => {
    const r = somarContasPorLoja([conta("a", 120, 500, "gold"), conta("a", 30, 100, "vip")]);
    expect(r).toEqual([conta("a", 150, 600, "vip")]);
  });

  it("lojas diferentes continuam separadas", () => {
    const r = somarContasPorLoja([conta("a", 10, 0, "bronze"), conta("b", 20, 0, "silver")]);
    expect(r).toHaveLength(2);
    expect(r.map((c) => c.shop_id)).toEqual(["a", "b"]);
  });
});

it("a ordem dos níveis é a do CHECK de loyalty_accounts.tier no banco", async () => {
  const { readFileSync } = await import("node:fs");
  const { join } = await import("node:path");
  const { ORDEM_DOS_NIVEIS } = await import("@/lib/cliente/contas-de-fidelidade");
  const sql = readFileSync(
    join(__dirname, "..", "..", "supabase/migrations/20261124000000_brizu_schema_inicial.sql"),
    "utf8",
  );
  const check = sql.match(/loyalty_accounts_tier_check CHECK \(\(tier = ANY \(ARRAY\[([^\]]+)\]/);
  expect(check, "CHECK do tier").not.toBeNull();
  const valores = [...check![1].matchAll(/'(\w+)'/g)].map((m) => m[1]);
  expect([...ORDEM_DOS_NIVEIS].sort()).toEqual([...valores].sort());
});

describe("proximaRecompensa: só a conta da loja da recompensa", () => {
  const conta = (shop_id: string, points: number, tier = "bronze") => ({
    shop_id,
    points,
    cashback_cents: 0,
    tier,
  });
  const recompensa = (shop_id: string, cost_points: number, min_tier: string | null = null) => ({
    id: `${shop_id}-${cost_points}`,
    shop_id,
    cost_points,
    min_tier,
  });

  it("pontos de outra loja não contam: 50 em A + 50 em B não liberam recompensa de 100 em A", () => {
    const r = proximaRecompensa([recompensa("a", 100)], [conta("a", 50), conta("b", 50)]);
    expect(r).toMatchObject({ saldo: 50, faltam: 50 });
  });

  it("nível mínimo acima do da conta tira a recompensa da lista", () => {
    expect(
      proximaRecompensa([recompensa("a", 10, "gold")], [conta("a", 500, "silver")]),
    ).toBeNull();
    expect(proximaRecompensa([recompensa("a", 10, "gold")], [conta("a", 500, "vip")])?.faltam).toBe(
      0,
    );
  });

  it("duas fichas na mesma loja NÃO somam para resgatar: 60 + 60 não liberam 100", () => {
    const r = proximaRecompensa([recompensa("a", 100)], [conta("a", 60), conta("a", 60)]);
    expect(r).toMatchObject({ saldo: 60, faltam: 40 });
    // vale a ficha de maior saldo que tenha o nível mínimo
    const s = situacaoDaRecompensa(recompensa("a", 100, "gold"), [
      conta("a", 500, "silver"),
      conta("a", 120, "gold"),
    ]);
    expect(s).toEqual({ saldo: 120, faltam: 0 });
  });

  it("escolhe a que falta menos; empate, a mais barata; sem conta na loja, não entra", () => {
    const r = proximaRecompensa(
      [recompensa("a", 300), recompensa("b", 120), recompensa("c", 10)],
      [conta("a", 250), conta("b", 100)],
    );
    expect(r?.recompensa.shop_id).toBe("b");
    expect(r?.faltam).toBe(20);
  });
});
