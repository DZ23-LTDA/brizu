import { useQuery } from "@tanstack/react-query";

import { lerSituacaoDeVinculos } from "@/lib/loja/ler-vinculos-de-servicos";
import { servicosSemProfissional } from "@/lib/loja/servicos-sem-profissional";

/** Chave do retrato de vínculos da loja: quem grava vínculos invalida esta chave. */
export const chaveDeVinculos = (shopId: string | null | undefined) =>
  ["servicos-sem-profissional", shopId] as const;

/**
 * Os serviços ativos e visíveis sem ninguém ativo para atender, na loja. `erro` é leitura que falhou (nunca
 * vira "tudo certo"); `carregando` é ainda sem resposta. Lista vazia só vale com `ok`.
 */
export function useServicosSemProfissional(shopId: string | null | undefined) {
  const consulta = useQuery({
    queryKey: chaveDeVinculos(shopId),
    enabled: !!shopId,
    queryFn: async () => {
      const situacao = await lerSituacaoDeVinculos(shopId!);
      return { situacao, soltos: servicosSemProfissional(situacao) };
    },
    refetchInterval: 60_000,
  });
  return {
    soltos: consulta.data?.soltos ?? [],
    situacao: consulta.data?.situacao ?? null,
    erro: consulta.isError,
    carregando: consulta.isPending && !!shopId,
    ok: consulta.isSuccess,
    refazer: () => void consulta.refetch(),
    refazendo: consulta.isFetching,
  };
}
