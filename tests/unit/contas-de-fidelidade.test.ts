import { describe, expect, it } from "vitest";

import {
  maiorNivel,
  proximaDoCatalogo,
  recompensasPorLoja,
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

it("as telas do cliente só citam níveis que o banco tem e não calculam nível por pontos", async () => {
  const { readFileSync } = await import("node:fs");
  const { join } = await import("node:path");
  const raiz = join(__dirname, "..", "..");
  for (const tela of ["fidelidade.tsx", "pontos.tsx"]) {
    const fonte = readFileSync(join(raiz, "src/routes/_authenticated/app", tela), "utf8");
    // a escala inventada na tela (Bronze 0, Prata 300, Ouro 1000, Diamante 3000) saiu
    expect(fonte, tela).not.toMatch(/\bTIERS\b|Diamante|tierFromPoints|nextTier/);
    // nenhum nome de nível escrito à mão: os nomes saem de nomeDoNivel
    expect(fonte, tela).not.toMatch(/"(Prata|Ouro|VIP)"/);
  }
});

describe("proximaDoCatalogo: só a conta da loja da recompensa", () => {
  const conta = (shop_id: string, points: number, tier = "bronze", cashback_cents = 0) => ({
    shop_id,
    points,
    cashback_cents,
    tier,
  });
  const recompensa = (
    shop_id: string,
    cost_points: number,
    min_tier: string | null = null,
    cost_cashback_cents = 0,
  ) => ({
    id: `${shop_id}-${cost_points}`,
    shop_id,
    cost_points,
    min_tier,
    cost_cashback_cents,
  });
  const proxima = (
    recompensas: ReturnType<typeof recompensa>[],
    contas: ReturnType<typeof conta>[],
  ) =>
    proximaDoCatalogo(
      recompensasPorLoja(
        [...new Set([...recompensas.map((r) => r.shop_id), ...contas.map((c) => c.shop_id)])],
        recompensas,
        contas,
      ),
    );

  it("pontos de outra loja não contam: 50 em A + 50 em B não liberam recompensa de 100 em A", () => {
    const r = proxima([recompensa("a", 100)], [conta("a", 50), conta("b", 50)]);
    expect(r).toMatchObject({ saldoDaFicha: 50, faltamPontos: 50, estado: "faltam" });
  });

  it("nível mínimo acima do da conta tira a recompensa", () => {
    expect(proxima([recompensa("a", 10, "gold")], [conta("a", 500, "silver")])).toBeNull();
    expect(proxima([recompensa("a", 10, "gold")], [conta("a", 500, "vip")])?.estado).toBe(
      "pode_resgatar",
    );
  });

  it("duas fichas na mesma loja NÃO somam para resgatar: 60 + 60 não liberam 100", () => {
    const r = proxima([recompensa("a", 100)], [conta("a", 60), conta("a", 60)]);
    expect(r).toMatchObject({ saldoDaFicha: 60, faltamPontos: 40 });
    // vale a ficha que tenha o nível mínimo, mesmo com menos pontos que outra
    const s = proxima(
      [recompensa("a", 100, "gold")],
      [conta("a", 500, "silver"), conta("a", 120, "gold")],
    );
    expect(s).toMatchObject({ saldoDaFicha: 120, faltamPontos: 0, estado: "pode_resgatar" });
  });

  it("escolhe a que falta menos; empate, a mais barata; sem conta na loja, não entra", () => {
    const r = proxima(
      [recompensa("a", 300), recompensa("b", 120), recompensa("c", 10)],
      [conta("a", 250), conta("b", 100)],
    );
    expect(r?.recompensa.shop_id).toBe("b");
    expect(r?.faltamPontos).toBe(20);
  });

  it("recompensa só de cashback fica no catálogo, mas não no destaque de pontos", () => {
    const contas = [conta("a", 0, "bronze", 5000)];
    const recompensas = [recompensa("a", 0, null, 1000)];
    const [a] = recompensasPorLoja(["a"], recompensas, contas);
    expect(a.recompensas[0]).toMatchObject({ estado: "pode_resgatar" });
    expect(proximaDoCatalogo([a])).toBeNull();
  });

  it("pontos sobrando mas cashback faltando NÃO vira 'já pode resgatar'", () => {
    const r = proxima([recompensa("a", 100, null, 2000)], [conta("a", 500, "bronze", 500)]);
    expect(r).toMatchObject({ estado: "faltam", faltamPontos: 0, faltamCashbackCents: 1500 });
  });
});

describe("recompensasPorLoja: catálogo por loja com quanto falta (R112)", () => {
  const conta = (shop_id: string, points: number, tier = "bronze", cashback_cents = 0) => ({
    shop_id,
    points,
    cashback_cents,
    tier,
  });
  const rec = (
    id: string,
    shop_id: string,
    cost_points: number,
    min_tier: string | null = "bronze",
    cost_cashback_cents = 0,
  ) => ({ id, shop_id, cost_points, min_tier, cost_cashback_cents });

  it("cada recompensa diz quanto falta, pelo saldo da PRÓPRIA loja", () => {
    const [a, b] = recompensasPorLoja(
      ["a", "b"],
      [rec("r1", "a", 100), rec("r2", "a", 50), rec("r3", "b", 100)],
      [conta("a", 80), conta("b", 500)],
    );
    expect(a.shop_id).toBe("a");
    expect(a.saldo).toBe(80);
    // ordem: a que falta menos primeiro
    expect(a.recompensas.map((s) => [s.recompensa.id, s.estado, s.faltamPontos])).toEqual([
      ["r2", "pode_resgatar", 0],
      ["r1", "faltam", 20],
    ]);
    // os 500 pontos da loja b não contam na loja a, e vice-versa
    expect(b.recompensas[0]).toMatchObject({ estado: "pode_resgatar", faltamPontos: 0 });
  });

  it("várias que exigem nível: todas no fim, em ordem estável de custo", () => {
    const [a] = recompensasPorLoja(
      ["a"],
      [
        rec("v3", "a", 30, "vip"),
        rec("v1", "a", 10, "vip"),
        rec("ok", "a", 999),
        rec("v2", "a", 20, "gold"),
      ],
      [conta("a", 0, "bronze")],
    );
    expect(a.recompensas.map((s) => s.recompensa.id)).toEqual(["ok", "v1", "v2", "v3"]);
  });

  it("nível abaixo do mínimo vira exige_nivel e vai para o fim", () => {
    const [a] = recompensasPorLoja(
      ["a"],
      [rec("vip", "a", 10, "vip"), rec("comum", "a", 300)],
      [conta("a", 100, "silver")],
    );
    expect(a.recompensas.map((s) => [s.recompensa.id, s.estado])).toEqual([
      ["comum", "faltam"],
      ["vip", "exige_nivel"],
    ]);
    expect(a.recompensas[1].nivelExigido).toBe("vip");
  });

  it("fichas da mesma loja não se somam: vale a de mais pontos com nível suficiente", () => {
    const [a] = recompensasPorLoja(
      ["a"],
      [rec("ouro", "a", 100, "gold")],
      [conta("a", 500, "bronze"), conta("a", 60, "gold")],
    );
    expect(a.saldo).toBe(500);
    // a barra usa a ficha que vale para a recompensa (60), não a de 500 sem nível
    expect(a.recompensas[0]).toMatchObject({
      estado: "faltam",
      faltamPontos: 40,
      saldoDaFicha: 60,
    });
  });

  it("vale a ficha que cobre pontos E cashback sozinha, não a de mais pontos", () => {
    const [a] = recompensasPorLoja(
      ["a"],
      [rec("misto", "a", 100, "bronze", 1000)],
      [conta("a", 900, "bronze", 0), conta("a", 150, "bronze", 1200)],
    );
    expect(a.recompensas[0]).toMatchObject({
      estado: "pode_resgatar",
      faltamPontos: 0,
      faltamCashbackCents: 0,
      saldoDaFicha: 150,
    });
  });

  it("loja sem conta ainda: saldo zero e falta o custo inteiro (bronze)", () => {
    const [a] = recompensasPorLoja(["a"], [rec("r", "a", 120), rec("p", "a", 5, "gold")], []);
    expect(a.saldo).toBe(0);
    expect(a.recompensas.map((s) => [s.estado, s.faltamPontos])).toEqual([
      ["faltam", 120],
      ["exige_nivel", 0],
    ]);
  });

  it("custo em cashback também entra no quanto falta", () => {
    const [a] = recompensasPorLoja(
      ["a"],
      [rec("c", "a", 0, "bronze", 1500)],
      [conta("a", 0, "bronze", 1000)],
    );
    expect(a.recompensas[0]).toMatchObject({
      estado: "faltam",
      faltamPontos: 0,
      faltamCashbackCents: 500,
    });
  });

  it("loja sem programa aparece com a lista vazia; repetidas e recompensas de fora saem", () => {
    const r = recompensasPorLoja(["a", "a", "b"], [rec("x", "z", 10)], [conta("a", 10)]);
    expect(r.map((l) => [l.shop_id, l.recompensas.length])).toEqual([
      ["a", 0],
      ["b", 0],
    ]);
  });
});
