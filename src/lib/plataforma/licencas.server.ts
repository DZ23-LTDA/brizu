import type { Database } from "@/integrations/supabase/types";
import type { PlanoNoBanco } from "@/lib/plataforma/licencas";
import { FUSO_PLATAFORMA, hojeNaLoja, inicioDoMes, instanteNaLoja } from "@/lib/shop-clock";

type Uso = Database["public"]["Functions"]["brizu_uso_das_licencas"]["Returns"][number];

/**
 * Uso e limite de cada estabelecimento para Licenças e Planos. O limite é o que o banco aplica ao ativar um profissional
 * (plan_entitlements, com teste e concessão); aqui não há número de plano. Quem chama já passou por assertSuperAdmin.
 */
export async function usoDasLicencas(): Promise<{ items: Uso[]; planos: PlanoNoBanco[] }> {
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  // o mês da contagem é um só para todas as lojas: o do relógio da plataforma
  const mes = inicioDoMes(hojeNaLoja(new Date(), FUSO_PLATAFORMA));
  const [uso, limites] = await Promise.all([
    supabaseAdmin.rpc("brizu_uso_das_licencas", {
      _desde: instanteNaLoja(mes, "00:00", FUSO_PLATAFORMA).toISOString(),
    }),
    supabaseAdmin
      .from("plan_entitlements")
      .select("tier, included, limit_value")
      .eq("feature", "profissionais_limite")
      .neq("tier", "trial"),
  ]);
  if (uso.error) throw new Error(uso.error.message);
  if (limites.error) throw new Error(limites.error.message);

  return {
    items: uso.data,
    planos: limites.data.map((l) => ({
      tier: l.tier,
      limite: l.included ? l.limit_value : 0,
    })),
  };
}
