import "@/lib/infra/zod-sem-eval";
import { QueryClient } from "@tanstack/react-query";
import { createRouter } from "@tanstack/react-router";
import { nonceDoPedido } from "@/lib/infra/nonce-do-pedido";
import { temTiposDeTransicao, tiposDaTransicao } from "@/lib/infra/transicao-de-tela";
import { routeTree } from "./routeTree.gen";

/**
 * Defaults de cache pensados para um painel SaaS multi-tenant:
 * - staleTime de 60s evita refetch em cada montagem de componente (navegação SPA)
 * - gcTime de 5min mantém dados quentes ao voltar para uma rota já visitada
 * - refetchOnWindowFocus desligado: em painéis operacionais gerava rajadas de
 *   requests ao alternar de aba sem ganho real de frescor
 */
export const getRouter = () => {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: {
        staleTime: 60_000,
        gcTime: 5 * 60_000,
        refetchOnWindowFocus: false,
        refetchOnReconnect: true,
        retry: 1,
      },
    },
  });

  const router = createRouter({
    routeTree,
    context: { queryClient },
    // CSP: o TanStack põe este código em todo script que escreve na página
    ssr: { nonce: nonceDoPedido() },
    scrollRestoration: true,
    // Só a conta do cliente anima a troca de tela; nas demais a função devolve false.
    defaultViewTransition: temTiposDeTransicao() && {
      types: ({ fromLocation, toLocation }) =>
        tiposDaTransicao(fromLocation?.pathname, toLocation.pathname),
    },
    defaultPreload: "intent",
    // Reaproveita o resultado do preload por 30s em vez de refazer tudo no clique.
    defaultPreloadStaleTime: 30_000,
    defaultPreloadDelay: 50,
    // Evita "piscada" de loading em transições rápidas.
    defaultPendingMs: 300,
    defaultPendingMinMs: 400,
  });

  return router;
};
