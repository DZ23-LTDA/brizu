import { supabase } from "@/integrations/supabase/client";
import type { SituacaoDeVinculos } from "@/lib/loja/servicos-sem-profissional";

const PAGINA = 1000;

/** Lê tudo, página a página: o limite de linhas da API não pode virar "serviço sem ninguém" falso. */
async function lerTodas<T>(
  pagina: (de: number, ate: number) => PromiseLike<{ data: T[] | null; error: unknown }>,
): Promise<T[]> {
  const todas: T[] = [];
  for (let de = 0; ; de += PAGINA) {
    const { data, error } = await pagina(de, de + PAGINA - 1);
    if (error) throw error instanceof Error ? error : new Error("falha na leitura");
    const lote = data ?? [];
    todas.push(...lote);
    if (lote.length < PAGINA) return todas;
  }
}

/**
 * O retrato de vínculos da loja (serviços, profissionais e `professional_services`), sob a RLS de quem lê.
 * Qualquer leitura que falhe LANÇA: nunca devolve retrato parcial (parcial viraria "ninguém atende" falso
 * ou, pior, "tudo certo").
 */
export async function lerSituacaoDeVinculos(shopId: string): Promise<SituacaoDeVinculos> {
  const [servicos, profissionais, vinculos] = await Promise.all([
    lerTodas((de, ate) =>
      supabase
        .from("services")
        .select("id, name, active, public_visible")
        .eq("shop_id", shopId)
        .order("id")
        .range(de, ate),
    ),
    lerTodas((de, ate) =>
      supabase
        .from("professionals")
        .select("id, name, active")
        .eq("shop_id", shopId)
        .order("id")
        .range(de, ate),
    ),
    lerTodas((de, ate) =>
      supabase
        .from("professional_services")
        .select("service_id, professional_id")
        .eq("shop_id", shopId)
        .order("professional_id")
        .order("service_id")
        .range(de, ate),
    ),
  ]);
  return { servicos, profissionais, vinculos };
}
