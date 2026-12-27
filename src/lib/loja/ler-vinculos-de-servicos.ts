import { supabase } from "@/integrations/supabase/client";
import { lerTodas } from "@/lib/comum/ler-todas";
import type { SituacaoDeVinculos } from "@/lib/loja/servicos-sem-profissional";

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
