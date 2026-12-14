import { supabase } from "@/integrations/supabase/client";
import { filtroDaBusca } from "@/lib/busca-de-cliente";

/** A fila começa com este tanto e cresce de tanto em tanto. */
export const CONVERSAS_POR_PASSO = 200;
/** Quantos achados a busca mostra; com mais, pede-se para continuar digitando. */
export const ACHADOS_NA_BUSCA = 50;
// o PostgREST corta cada resposta em 1000 linhas
const POR_PEDIDO = 1000;

export type LinhaDaFila = { id: string; last_message_at: string | null };

/** Depois de quem veio por último na ordem (última mensagem desc, sem data no fim, id desc). */
export function depoisDe(ultima: LinhaDaFila): string {
  const { id, last_message_at: quando } = ultima;
  if (!quando) return `and(last_message_at.is.null,id.lt.${id})`;
  return `last_message_at.lt."${quando}",and(last_message_at.eq."${quando}",id.lt.${id}),last_message_at.is.null`;
}

/**
 * As conversas abertas da loja, da mais recente para a mais antiga, até
 * `quantas`; `mais` diz se ficou alguma de fora. Com `termo`, só as que casam
 * pelo nome do contato ou pelo telefone, em TODAS as abertas.
 *
 * Cada leitura relê a janela inteira na mesma ordem: uma conversa que recebe
 * mensagem sobe, sem ficar repetida nem sumir. Segue por cursor até a janela
 * encher ou a página vir vazia: o teto do servidor pode ser menor que o pedido
 * (como em src/lib/leitura-paginada.ts), então página curta não é o fim.
 */
export async function lerFilaDeConversas<T extends LinhaDaFila>(
  shopId: string,
  quantas: number,
  termo = "",
): Promise<{ conversas: T[]; mais: boolean }> {
  const filtro = filtroDaBusca(termo);
  const lidas = new Map<string, T>();
  let ultima: T | null = null;
  // uma além do que se mostra: é o que diz se há mais
  while (lidas.size <= quantas) {
    const pedido = Math.min(POR_PEDIDO, quantas + 1 - lidas.size);
    let consulta = supabase
      .from("whatsapp_conversations")
      .select("*")
      .eq("shop_id", shopId)
      .in("status", ["open", "pending"]);
    if (filtro)
      consulta = consulta.filter(
        filtro.coluna === "name" ? "contact_name" : "phone",
        filtro.operador,
        filtro.valor,
      );
    if (ultima) consulta = consulta.or(depoisDe(ultima));
    const { data, error } = await consulta
      .order("last_message_at", { ascending: false, nullsFirst: false })
      .order("id", { ascending: false })
      .limit(pedido);
    if (error) throw error;
    const pagina = (data ?? []) as unknown as T[];
    const antes = lidas.size;
    for (const c of pagina) lidas.set(c.id, c);
    // página vazia, ou sem ninguém novo: acabou
    if (lidas.size === antes) break;
    ultima = pagina[pagina.length - 1]!;
  }
  const conversas = [...lidas.values()];
  return { conversas: conversas.slice(0, quantas), mais: conversas.length > quantas };
}
