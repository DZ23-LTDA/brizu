import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import type { Message } from "@/components/admin/atendimento/types";
import { supabase } from "@/integrations/supabase/client";

export const MENSAGENS_POR_PASSO = 500;

/** Da mais antiga para a mais nova, sem buraco entre elas. */
export type JanelaDeMensagens = { mensagens: Message[]; haAnteriores: boolean };

/** Um passo de mensagens: as mais novas, ou as logo antes de `antesDe`. */
async function lerPasso(
  shopId: string,
  conversaId: string,
  antesDe?: Pick<Message, "id" | "created_at">,
): Promise<JanelaDeMensagens> {
  let q = supabase
    .from("whatsapp_messages")
    .select("id, direction, body, status, created_at, error, media_type, sent_by, apagada_em")
    .eq("conversation_id", conversaId)
    .eq("shop_id", shopId);
  if (antesDe) {
    const { created_at: em, id } = antesDe;
    q = q.or(`created_at.lt."${em}",and(created_at.eq."${em}",id.lt.${id})`);
  }
  // uma a mais que o passo: é ela que diz se há anteriores
  const { data, error } = await q
    .order("created_at", { ascending: false })
    .order("id", { ascending: false })
    .limit(MENSAGENS_POR_PASSO + 1);
  if (error) throw error;
  const lidas = data as unknown as Message[];
  return {
    mensagens: lidas.slice(0, MENSAGENS_POR_PASSO).reverse(),
    haAnteriores: lidas.length > MENSAGENS_POR_PASSO,
  };
}

/**
 * Junta as mais novas, recém-lidas, ao que a tela já tem. A emenda é a mensagem mais antiga da
 * leitura: se a tela a tem, o que vem antes dela continua. Se não tem (chegou mais que um passo de
 * uma vez), haveria buraco: fica só a leitura, e as anteriores se carregam de novo.
 */
export function juntarNovas(
  tela: JanelaDeMensagens | undefined,
  novas: JanelaDeMensagens,
): JanelaDeMensagens {
  if (!tela || !novas.haAnteriores) return novas;
  const emenda = tela.mensagens.findIndex((m) => m.id === novas.mensagens[0]!.id);
  if (emenda < 0) return novas;
  return {
    mensagens: [...tela.mensagens.slice(0, emenda), ...novas.mensagens],
    haAnteriores: emenda > 0 ? tela.haAnteriores : true,
  };
}

/**
 * A releitura só traz as mais novas. O que foi apagado para todos entre as anteriores, já na tela,
 * perde o texto aqui.
 */
async function semAsApagadas(
  shopId: string,
  conversaId: string,
  janela: JanelaDeMensagens,
): Promise<JanelaDeMensagens> {
  const { data, error } = await supabase
    .from("whatsapp_messages")
    .select("id, apagada_em")
    .eq("conversation_id", conversaId)
    .eq("shop_id", shopId)
    .not("apagada_em", "is", null);
  if (error) throw error;
  const lidas = data as unknown as Array<{ id: string; apagada_em: string }>;
  const apagadas = new Map(lidas.map((m) => [m.id, m.apagada_em]));
  return {
    ...janela,
    mensagens: janela.mensagens.map((m) => {
      const em = apagadas.get(m.id);
      return em ? { ...m, body: null, media_type: null, apagada_em: em } : m;
    }),
  };
}

/** As mensagens da conversa aberta: as mais novas, e "Carregar anteriores" para o resto. */
export function useMensagensDaConversa(shopId: string | undefined, conversaId: string | null) {
  const qc = useQueryClient();
  const chaveDe = (loja: string, conversa: string) => ["atend-msgs", loja, conversa] as const;
  const ligada = !!shopId && !!conversaId;

  const consulta = useQuery({
    queryKey: ["atend-msgs", shopId, conversaId],
    enabled: ligada,
    refetchInterval: 5000,
    // conversa fechada não fica em memória: ao reabrir, nada apagado nesse meio-tempo reaparece
    gcTime: 0,
    queryFn: async () => {
      const novas = await lerPasso(shopId!, conversaId!);
      const janela = juntarNovas(qc.getQueryData(chaveDe(shopId!, conversaId!)), novas);
      const temAnteriores = janela.mensagens.length > novas.mensagens.length;
      return temAnteriores ? semAsApagadas(shopId!, conversaId!, janela) : janela;
    },
  });

  const anteriores = useMutation({
    mutationFn: async (alvo: { shopId: string; conversaId: string; primeira: Message }) => {
      const chave = chaveDe(alvo.shopId, alvo.conversaId);
      const passo = await lerPasso(alvo.shopId, alvo.conversaId, alvo.primeira);
      // uma atualização em curso gravaria a janela sem estas: sai, e a próxima vem em 5 segundos
      await qc.cancelQueries({ queryKey: chave });
      qc.setQueryData<JanelaDeMensagens>(chave, (tela) =>
        // a janela recomeçou enquanto lia: emendar aqui abriria um buraco
        tela?.mensagens[0]?.id === alvo.primeira.id
          ? {
              mensagens: [...passo.mensagens, ...tela.mensagens],
              haAnteriores: passo.haAnteriores,
            }
          : tela,
      );
    },
  });
  // o estado do botão é o desta conversa, não o da que estava aberta antes
  const daqui =
    anteriores.variables?.shopId === shopId && anteriores.variables?.conversaId === conversaId;
  const primeira = consulta.data?.mensagens[0];

  return {
    mensagens: consulta.data?.mensagens,
    haAnteriores: !!consulta.data?.haAnteriores,
    carregandoAnteriores: daqui && anteriores.isPending,
    falhouAnteriores: daqui && anteriores.isError,
    carregarAnteriores: () => {
      if (shopId && conversaId && primeira) anteriores.mutate({ shopId, conversaId, primeira });
    },
  };
}
