import { createMiddleware } from "@tanstack/react-start";
import { contextoDaSessao } from "@/lib/conta/contexto-da-sessao.server";

/** Exige sessão. A sessão aberta pelo suporte na conta de outra pessoa é RECUSADA. */
export const requireSupabaseAuth = createMiddleware({ type: "function" }).server(
  async ({ next }) => {
    const { supabase, userId, claims } = await contextoDaSessao();
    return next({ context: { supabase, userId, claims } });
  },
);

/**
 * Exige sessão e aceita também a de suporte. Só para leitura em que a loja é conferida pela sessão de quem chama
 * (o banco limita a sessão de suporte ao estabelecimento escolhido; a chave de serviço, não).
 * A lista de quem usa está em tests/unit/portas-do-suporte.test.ts.
 */
export const requireSupabaseAuthOuSuporte = createMiddleware({ type: "function" }).server(
  async ({ next }) => {
    const { supabase, userId, claims, emSuporte } = await contextoDaSessao("suporte");
    return next({ context: { supabase, userId, claims, emSuporte } });
  },
);

/**
 * Só para as funções que CONFEREM o segundo fator: aceita a sessão que ainda não passou por ele e diz isso em
 * `faltaFator`. Em qualquer outra função, use requireSupabaseAuth.
 */
export const requireSessaoNaEntrada = createMiddleware({ type: "function" }).server(
  async ({ next }) => next({ context: await contextoDaSessao("sem-fator") }),
);
