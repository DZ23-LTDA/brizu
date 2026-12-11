import type { ContextKind, UserContext } from "@/lib/active-context";
import { useAuth } from "./use-auth";
import { useUserContexts } from "./use-contexts";
import { useCurrentShop } from "./use-current-shop";

/**
 * Qual loja a tela deve usar, sem adivinhar.
 *
 * 1. Contexto escolhido no seletor (`active.shopId`): é ele.
 * 2. Sem contexto escolhido, só serve se houver UMA loja possível para o tipo
 *    de tela (ex.: o dono de uma loja só que abriu /admin direto pelo link).
 * 3. Com mais de uma loja possível, devolve null: a pessoa escolhe. Nunca cai
 *    na "primeira loja" — era assim que dono de várias lojas lia e gravava na
 *    loja errada.
 */
/** Lojas em que a pessoa pode operar neste tipo de tela (cliente não conta). */
export function lojasPossiveis(contexts: readonly UserContext[], kind?: ContextKind) {
  return new Set(
    contexts
      .filter((c) => (kind ? c.kind === kind : c.kind !== "customer"))
      .map((c) => c.shopId)
      .filter((id): id is string => Boolean(id)),
  );
}

export function resolverLojaAtiva(
  contexts: readonly UserContext[],
  active: UserContext | null,
  kind?: ContextKind,
): string | null {
  const lojas = lojasPossiveis(contexts, kind);
  // o contexto escolhido só vale se a pessoa tem um contexto deste tipo de tela
  // naquela loja (ex.: escolher "cliente da loja X" não abre o admin da X)
  if (active?.shopId && lojas.has(active.shopId)) return active.shopId;
  return lojas.size === 1 ? [...lojas][0] : null;
}

/**
 * A loja em que a pessoa está operando, já conferida (membro da loja e do motor
 * de agenda do Brizu). `precisaEscolher` indica mais de uma loja possível e
 * nenhuma escolhida no seletor.
 */
export function useActiveShop(opcoes?: { kind?: ContextKind }) {
  const { user, loading: authLoading } = useAuth();
  const { contexts, active, loading: ctxLoading } = useUserContexts();
  const carregandoContextos = authLoading || ctxLoading;
  const shopId = carregandoContextos ? null : resolverLojaAtiva(contexts, active, opcoes?.kind);
  // sem loja resolvida, o hook não consulta nada (e não cai em fallback algum)
  const atual = useCurrentShop(shopId ? user?.id : null, shopId);
  // na troca A→B o useCurrentShop ainda guarda a A até a B chegar: só entrega a
  // loja se ela for a resolvida agora, para nenhuma tela ler ou gravar na anterior
  const lojaCerta = shopId && atual.shop?.id === shopId ? atual.shop : null;
  return {
    shop: lojaCerta,
    shopId,
    loading: carregandoContextos || (shopId ? atual.loading : false),
    error: shopId ? atual.error : null,
    // mais de uma loja possível e nenhuma escolhida (sem loja alguma não é "escolher")
    precisaEscolher:
      !carregandoContextos && !!user && !shopId && lojasPossiveis(contexts, opcoes?.kind).size > 1,
  };
}
