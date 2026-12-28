import { useQuery, useQueryClient } from "@tanstack/react-query";

import { FormasRecebidas } from "@/components/comandas/formas-recebidas";
import { DINHEIRO_FORA_DO_CAIXA } from "@/lib/financeiro/turnos-do-caixa";
import { lerDevolucoes } from "@/lib/financeiro/devolver-no-balcao";
import { corrigirFormas, POR_QUE_NAO_CORRIGE } from "@/lib/financeiro/formas-de-pagamento";

/**
 * Quanto entrou por cada forma na comanda fechada, e "Corrigir a forma" (migração 20261124003465). Até quando se
 * corrige, e quem vê as correções: tudo vem do banco, na mesma leitura das devoluções.
 */
export function FormasDaComanda({
  shopId,
  comandaId,
  fuso,
  acesso,
  aoMudar,
}: {
  shopId: string;
  comandaId: string;
  /** o relógio do estabelecimento (shops.timezone) */
  fuso: string;
  /** pessoa e papel de quem lê: entra na chave do cache */
  acesso: string;
  aoMudar: () => void;
}) {
  const qc = useQueryClient();
  // a mesma chave de DevolucoesDaComanda: uma leitura serve às duas, e é ela quem mostra o erro com "Tentar de novo"
  const chaveDoCache = ["comanda-devolucoes", shopId, comandaId, acesso];
  const leitura = useQuery({ queryKey: chaveDoCache, queryFn: () => lerDevolucoes(comandaId) });

  if (!leitura.data || leitura.data.formas.length === 0) return null;
  const { formas, naoCorrige, correcoes, foraDoCaixa } = leitura.data;

  return (
    <FormasRecebidas
      aviso={foraDoCaixa ? DINHEIRO_FORA_DO_CAIXA : null}
      formas={formas}
      naoCorrige={naoCorrige && POR_QUE_NAO_CORRIGE[naoCorrige]}
      correcoes={correcoes}
      fuso={fuso}
      corrigir={(novas) => corrigirFormas(comandaId, novas)}
      aoCorrigir={(corrigiu) => {
        void qc.invalidateQueries({ queryKey: chaveDoCache });
        if (corrigiu) aoMudar();
      }}
    />
  );
}
