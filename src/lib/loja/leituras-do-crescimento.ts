/**
 * Leituras do Consultor de crescimento SEM o corte de 1.000 linhas (R63, lote 2).
 *
 * O PostgREST corta cada resposta em 1.000 linhas; um `.limit(5000)` não vale. A tela somava receita e
 * ocupação sobre a primeira página e contava visitas pelo tamanho dela, sem aviso. Aqui:
 *  - atendimentos e notas vêm por cursor (data, id), todas as páginas (lerTodasAsPaginas);
 *  - visitas, reservas e cliques saem de CONTAGENS no banco (count exact, head), nunca do tamanho
 *    de uma lista.
 * Qualquer leitura que falhe LANÇA: a tela marca "números incompletos", nunca mostra uma soma cortada.
 */
import { supabase } from "@/integrations/supabase/client";
import { lerTodasAsPaginas, type RespostaDaPagina } from "@/lib/comum/leitura-paginada";

export type AtendimentoDoCrescimento = {
  id: string;
  status: string;
  price: number | null;
  starts_at: string;
  ends_at: string | null;
  professional_id: string | null;
  service_id: string | null;
  client_id: string | null;
};

type Cliente = typeof supabase;

export async function lerAtendimentosDoCrescimento(
  shopId: string,
  desde: string,
  cliente: Cliente = supabase,
): Promise<AtendimentoDoCrescimento[]> {
  const lido = await lerTodasAsPaginas<AtendimentoDoCrescimento>((depoisDe, tamanho) => {
    let q = cliente
      .from("appointments")
      .select("id,status,price,starts_at,ends_at,professional_id,service_id,client_id")
      .eq("shop_id", shopId)
      .gte("starts_at", desde);
    if (depoisDe) {
      q = q.or(
        `starts_at.gt."${depoisDe.starts_at}",and(starts_at.eq."${depoisDe.starts_at}",id.gt.${depoisDe.id})`,
      );
    }
    return q
      .order("starts_at", { ascending: true })
      .order("id", { ascending: true })
      .limit(tamanho) as unknown as PromiseLike<RespostaDaPagina<AtendimentoDoCrescimento>>;
  });
  if (lido.tipo !== "ok") throw new Error("Erro ao carregar os atendimentos");
  return lido.linhas;
}

type NotaLida = { id: string; created_at: string; rating: number };

export async function lerNotasDoPeriodo(
  shopId: string,
  desde: string,
  cliente: Cliente = supabase,
): Promise<{ rating: number }[]> {
  const lido = await lerTodasAsPaginas<NotaLida>((depoisDe, tamanho) => {
    let q = cliente
      .from("shop_reviews")
      .select("id,created_at,rating")
      .eq("shop_id", shopId)
      .gte("created_at", desde);
    if (depoisDe) {
      q = q.or(
        `created_at.gt."${depoisDe.created_at}",and(created_at.eq."${depoisDe.created_at}",id.gt.${depoisDe.id})`,
      );
    }
    return q
      .order("created_at", { ascending: true })
      .order("id", { ascending: true })
      .limit(tamanho) as unknown as PromiseLike<RespostaDaPagina<NotaLida>>;
  });
  if (lido.tipo !== "ok") throw new Error("Erro ao carregar as avaliações");
  return lido.linhas.map((n) => ({ rating: n.rating }));
}

/** Quantos eventos do tipo houve desde `desde`: contagem no banco, não o tamanho de uma lista. */
export async function contarEventos(
  shopId: string,
  desde: string,
  tipo:
    | "shop_view"
    | "booking_completed"
    | "whatsapp_click"
    | "book_click"
    | "search"
    | "city_view",
  cliente: Cliente = supabase,
): Promise<number> {
  const { count, error } = await cliente
    .from("marketplace_analytics")
    .select("id", { count: "exact", head: true })
    .eq("shop_id", shopId)
    .eq("event_type", tipo)
    .gte("created_at", desde);
  if (error || count === null || count === undefined) throw new Error("Erro ao contar os eventos");
  return count;
}
