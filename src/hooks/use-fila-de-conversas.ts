import { useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";

import type { Conv } from "@/components/admin/atendimento/types";
import { useTextoAtrasado } from "@/hooks/use-texto-atrasado";
import {
  ACHADOS_NA_BUSCA,
  CONVERSAS_POR_PASSO,
  atualizarJanela,
  contarConversas,
  lerFilaDeConversas,
  type Aba,
  type JanelaDaFila,
  type LinhaDaFila,
} from "@/lib/atendimento/fila-de-conversas";

const A_CADA = 8000;

type Conversa = Conv & LinhaDaFila;

/**
 * A lista de conversas da aba escolhida: janela que cresce em "Carregar mais" e
 * se atualiza só com o que mudou, contadores das abas e busca no servidor.
 */
export function useFilaDeConversas({
  shopId,
  pessoa,
  aba: tipo,
  busca,
}: {
  shopId: string | undefined;
  pessoa: string | undefined;
  aba: "all" | "mine" | "unassigned" | "dept";
  busca: string;
}) {
  const qc = useQueryClient();
  const aba: Aba =
    tipo === "mine"
      ? { tipo: "minhas", pessoa: pessoa ?? "" }
      : tipo === "unassigned"
        ? { tipo: "fila" }
        : { tipo: "todas" };
  const ligada = !!shopId && (aba.tipo !== "minhas" || !!pessoa);

  // o tamanho pedido de cada aba; na troca de loja todas voltam ao começo
  const tamanhos = useRef<{ loja: string | undefined; porAba: Record<string, number> }>({
    loja: shopId,
    porAba: {},
  });
  if (shopId && tamanhos.current.loja !== shopId) tamanhos.current = { loja: shopId, porAba: {} };
  const [, redesenhar] = useState(0);
  const quantas = tamanhos.current.porAba[aba.tipo] ?? CONVERSAS_POR_PASSO;

  const chave = ["atend-convs", shopId, "fila", aba.tipo, pessoa] as const;
  const fila = useQuery({
    queryKey: chave,
    enabled: ligada,
    refetchInterval: A_CADA,
    queryFn: () =>
      atualizarJanela<Conversa>(qc.getQueryData<JanelaDaFila<Conversa>>(chave), {
        shopId: shopId!,
        aba,
        quantas: tamanhos.current.porAba[aba.tipo] ?? CONVERSAS_POR_PASSO,
      }),
  });

  const contagem = useQuery({
    queryKey: ["atend-convs", shopId, "contagem", pessoa],
    enabled: !!shopId,
    refetchInterval: A_CADA,
    queryFn: async () => {
      const [all, mine, unassigned] = await Promise.all([
        contarConversas(shopId!, { tipo: "todas" }),
        pessoa ? contarConversas(shopId!, { tipo: "minhas", pessoa }) : Promise.resolve(0),
        contarConversas(shopId!, { tipo: "fila" }),
      ]);
      return { all, mine, unassigned };
    },
  });

  // a busca vai ao servidor, na aba escolhida
  const termo = busca.trim();
  const termoAtrasado = useTextoAtrasado(termo);
  const termoLido = termo ? termoAtrasado : "";
  const achadas = useQuery({
    queryKey: ["atend-convs", shopId, "busca", aba.tipo, pessoa, termoLido],
    enabled: ligada && !!termoLido,
    refetchInterval: A_CADA,
    queryFn: () =>
      lerFilaDeConversas<Conversa>(shopId!, ACHADOS_NA_BUSCA, { termo: termoLido, aba }),
    // enquanto o texto novo não responde, ficam os achados anteriores DESTA loja,
    // aba e pessoa
    placeholderData: (anterior, consultaAnterior) => {
      const k = consultaAnterior?.queryKey;
      return k?.[1] === shopId && k?.[3] === aba.tipo && k?.[4] === pessoa ? anterior : undefined;
    },
  });

  const emBusca = !!termo;
  const atual = emBusca ? achadas : fila;

  return {
    conversas: atual.data?.conversas ?? [],
    mais: !!atual.data?.mais,
    contagem: contagem.data ?? null,
    // sem loja ou pessoa a consulta nem começa: ainda não dá para dizer "nenhuma"
    carregando: !ligada || atual.isLoading || (emBusca && !achadas.data && !achadas.isError),
    erro: atual.isError,
    tentando: atual.isFetching,
    tentar: () => void atual.refetch(),
    carregandoMais: fila.isFetching && !!fila.data?.mais && fila.data.conversas.length < quantas,
    carregarMais: () => {
      tamanhos.current.porAba[aba.tipo] = quantas + CONVERSAS_POR_PASSO;
      redesenhar((n) => n + 1);
      // cancela a atualização em curso: a nova já lê o tamanho novo
      void fila.refetch();
    },
  };
}
