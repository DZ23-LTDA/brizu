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

type RecompensaDoCatalogo = Recompensa & { id: string; cost_cashback_cents?: number | null };

/** Como uma recompensa está para o cliente, na loja dela. */
export type SituacaoNoCatalogo<R> = {
  recompensa: R;
  /**
   * pode_resgatar: saldo de pontos e de cashback cobre o custo;
   * faltam: falta saldo (faltamPontos e/ou faltamCashbackCents > 0);
   * exige_nivel: nenhuma ficha da loja tem o nível mínimo (nivelExigido).
   */
  estado: "pode_resgatar" | "faltam" | "exige_nivel";
  faltamPontos: number;
  faltamCashbackCents: number;
  /** Pontos da ficha que vale para ESTA recompensa (base da barra de progresso). */
  saldoDaFicha: number;
  nivelExigido: string;
};

export type LojaDoCatalogo<R> = {
  shop_id: string;
  /** A pessoa já tem conta de pontos nesta loja (pelo menos uma ficha). */
  temConta: boolean;
  /** Pontos da ficha com mais pontos na loja (é uma ficha que o resgate debita). */
  saldo: number;
  recompensas: SituacaoNoCatalogo<R>[];
};

/**
 * Catálogo de recompensas agrupado por loja, para /app/fidelidade: para cada
 * loja em que o usuário tem ficha, o saldo e, para cada recompensa ATIVA dela,
 * quanto falta. Regra do resgate (redeem_reward_safe): vale a ficha da própria
 * loja com nível suficiente (fichas não se somam, pontos de outra loja não
 * contam). Como o resgate debita UMA ficha, vale a ficha elegível que chega
 * mais perto de cobrir os dois custos sozinha: a que falta menos pontos e,
 * empatando, menos cashback (uma que cobre tudo ganha de qualquer outra).
 * Sem conta ainda na loja, o saldo é zero (falta o custo inteiro), salvo
 * recompensa acima de bronze, que exige nível. Ordem: lojas como em `lojas`
 * (repetidas saem), recompensas da que falta menos para a que falta mais.
 */
export function recompensasPorLoja<R extends RecompensaDoCatalogo>(
  lojas: readonly string[],
  recompensas: readonly R[],
  contas: readonly Conta[],
): LojaDoCatalogo<R>[] {
  const resultado: LojaDoCatalogo<R>[] = [];
  for (const shopId of new Set(lojas)) {
    const daLoja = contas.filter((c) => c.shop_id === shopId);
    const saldo = daLoja.reduce((m, c) => Math.max(m, c.points), 0);
    const itens: SituacaoNoCatalogo<R>[] = [];
    for (const r of recompensas) {
      if (r.shop_id !== shopId) continue;
      const nivelExigido = r.min_tier ?? "bronze";
      const custoPontos = Math.max(0, r.cost_points);
      const custoCashback = Math.max(0, r.cost_cashback_cents ?? 0);
      let melhor: { conta: Conta; faltamPontos: number; faltamCashbackCents: number } | null = null;
      for (const c of daLoja) {
        if (maiorNivel([c.tier, nivelExigido]) !== c.tier) continue;
        const faltamPontos = Math.max(0, custoPontos - c.points);
        const faltamCashbackCents = Math.max(0, custoCashback - c.cashback_cents);
        if (
          !melhor ||
          faltamPontos < melhor.faltamPontos ||
          (faltamPontos === melhor.faltamPontos && faltamCashbackCents < melhor.faltamCashbackCents)
        )
          melhor = { conta: c, faltamPontos, faltamCashbackCents };
      }
      if (!melhor && (daLoja.length > 0 || nivelExigido !== "bronze")) {
        itens.push({
          recompensa: r,
          estado: "exige_nivel",
          faltamPontos: 0,
          faltamCashbackCents: 0,
          saldoDaFicha: 0,
          nivelExigido,
        });
        continue;
      }
      // sem conta ainda na loja (recompensa de bronze): saldo zero
      const faltamPontos = melhor ? melhor.faltamPontos : custoPontos;
      const faltamCashbackCents = melhor ? melhor.faltamCashbackCents : custoCashback;
      itens.push({
        recompensa: r,
        estado: faltamPontos === 0 && faltamCashbackCents === 0 ? "pode_resgatar" : "faltam",
        faltamPontos,
        faltamCashbackCents,
        saldoDaFicha: melhor?.conta.points ?? 0,
        nivelExigido,
      });
    }
    // exige_nivel vai para o fim; comparação explícita (sem Infinity - Infinity = NaN)
    const nivel = (s: SituacaoNoCatalogo<R>) => (s.estado === "exige_nivel" ? 1 : 0);
    itens.sort(
      (a, b) =>
        nivel(a) - nivel(b) ||
        a.faltamPontos - b.faltamPontos ||
        a.faltamCashbackCents - b.faltamCashbackCents ||
        a.recompensa.cost_points - b.recompensa.cost_points,
    );
    resultado.push({ shop_id: shopId, temConta: daLoja.length > 0, saldo, recompensas: itens });
  }
  return resultado;
}

/**
 * A próxima recompensa a destacar (cartão e resumo de /app/fidelidade), tirada
 * do MESMO catálogo, para seguir a mesma regra (ficha da loja, nível mínimo,
 * pontos E cashback): entre as recompensas de pontos das lojas em que a pessoa
 * já tem conta, a que falta menos pontos; empate, menos cashback; empate, a
 * mais barata. Recompensa que exige nível acima do da pessoa não entra, nem a
 * que custa só cashback (o cartão em destaque mede pontos; ela segue no catálogo).
 */
export function proximaDoCatalogo<R extends RecompensaDoCatalogo>(
  catalogo: readonly LojaDoCatalogo<R>[],
): SituacaoNoCatalogo<R> | null {
  let melhor: SituacaoNoCatalogo<R> | null = null;
  for (const loja of catalogo) {
    if (!loja.temConta) continue;
    for (const s of loja.recompensas) {
      if (s.estado === "exige_nivel" || s.recompensa.cost_points <= 0) continue;
      if (
        !melhor ||
        s.faltamPontos < melhor.faltamPontos ||
        (s.faltamPontos === melhor.faltamPontos &&
          (s.faltamCashbackCents < melhor.faltamCashbackCents ||
            (s.faltamCashbackCents === melhor.faltamCashbackCents &&
              s.recompensa.cost_points < melhor.recompensa.cost_points)))
      )
        melhor = s;
    }
  }
  return melhor;
}
