/**
 * Ordem real de loyalty_accounts.tier, como o banco grava (CHECK
 * loyalty_accounts_tier_check: bronze, silver, gold, vip). Os nomes em
 * português de /app/fidelidade são outra escala, calculada pelos pontos.
 */
export const ORDEM_DOS_NIVEIS = ["bronze", "silver", "gold", "vip"] as const;

/** O maior nível pela hierarquia, não pela ordem alfabética ("gold" < "vip"; "silver" > "gold" no alfabeto). */
export function maiorNivel(niveis: readonly string[]): string {
  let melhor = "bronze";
  for (const n of niveis) {
    if (ORDEM_DOS_NIVEIS.indexOf(n as never) > ORDEM_DOS_NIVEIS.indexOf(melhor as never)) {
      melhor = n;
    }
  }
  return melhor;
}

type Conta = { shop_id: string; points: number; cashback_cents: number; tier: string };

/**
 * Uma conta por loja. Com os dois vínculos (auth_user_id e user_id) a mesma
 * pessoa pode ter duas fichas, e cada ficha a sua conta, na mesma loja: são
 * dois saldos reais dela, então os pontos e o cashback se SOMAM e o nível é o
 * maior. Sem isso a loja aparecia duas vezes em /app/pontos.
 */
export function somarContasPorLoja<T extends Conta>(contas: readonly T[]): T[] {
  const porLoja = new Map<string, T>();
  for (const c of contas) {
    const atual = porLoja.get(c.shop_id);
    porLoja.set(
      c.shop_id,
      atual
        ? {
            ...atual,
            points: atual.points + c.points,
            cashback_cents: atual.cashback_cents + c.cashback_cents,
            tier: maiorNivel([atual.tier, c.tier]),
          }
        : c,
    );
  }
  return [...porLoja.values()];
}

type Recompensa = { shop_id: string; cost_points: number; min_tier: string | null };

/**
 * Saldo que vale para UMA recompensa: o da conta (ficha) da loja dela com mais
 * pontos e nível suficiente. O resgate (redeem_reward_safe) debita uma ficha só,
 * então fichas da mesma loja NÃO se somam aqui (somariam só na exibição de
 * /app/pontos); pontos de outra loja não contam; nível mínimo acima do da conta
 * tira a recompensa. null = nenhuma conta da loja pode resgatá-la.
 */
export function situacaoDaRecompensa(
  r: Recompensa,
  contas: readonly Conta[],
): { saldo: number; faltam: number } | null {
  let saldo: number | null = null;
  for (const c of contas) {
    if (c.shop_id !== r.shop_id) continue;
    if (maiorNivel([c.tier, r.min_tier ?? "bronze"]) !== c.tier) continue;
    if (saldo === null || c.points > saldo) saldo = c.points;
  }
  if (saldo === null) return null;
  return { saldo, faltam: Math.max(0, r.cost_points - saldo) };
}

/**
 * A próxima recompensa a mostrar: a que falta menos (empate: a mais barata),
 * pela situação de cada uma (ver situacaoDaRecompensa). Antes a tela somava os
 * pontos de todas as lojas e ignorava o nível mínimo: prometia resgate que o
 * servidor recusava.
 */
export function proximaRecompensa<R extends Recompensa>(
  recompensas: readonly R[],
  contas: readonly Conta[],
): { recompensa: R; saldo: number; faltam: number } | null {
  let melhor: { recompensa: R; saldo: number; faltam: number } | null = null;
  for (const r of recompensas) {
    if (r.cost_points <= 0) continue;
    const s = situacaoDaRecompensa(r, contas);
    if (!s) continue;
    if (
      !melhor ||
      s.faltam < melhor.faltam ||
      (s.faltam === melhor.faltam && r.cost_points < melhor.recompensa.cost_points)
    ) {
      melhor = { recompensa: r, ...s };
    }
  }
  return melhor;
}
