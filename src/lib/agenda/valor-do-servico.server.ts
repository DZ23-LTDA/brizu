// SERVER-ONLY · O valor de um serviço com um profissional, lido na hora de gravar.
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { valorEfetivo, type ValorDoServico } from "./valor-do-servico";

/**
 * Filtro do vínculo quando não há profissional escolhido: nenhum casa com o id nulo. Sem `!inner`, o filtro
 * só esvazia a lista de vínculos: o serviço continua vindo, com o valor dele.
 */
export const NENHUM_PROFISSIONAL = "00000000-0000-0000-0000-000000000000";

type Leitura =
  | { ok: true; valor: (ValorDoServico & { name: string | null }) | null }
  | { ok: false; code: string | undefined };

/**
 * Sem profissional ("qualquer") ou sem vínculo com o serviço, o do serviço: a equipe pode agendar fora do
 * vínculo (book_appointment_safe), e a reserva pública recusa no banco (professional_service_mismatch).
 * `valor` nulo: o serviço não é desta loja. Falha de leitura não é "serviço inexistente".
 */
export async function lerValorDoServico(
  onde: { shopId: string; serviceId: string; professionalId: string | null },
  sinal?: AbortSignal,
): Promise<Leitura> {
  // uma consulta só: em duas, uma edição no meio juntaria preço e duração que nunca valeram juntos
  let consulta = supabaseAdmin
    .from("services")
    .select("name, price, duration_minutes, professional_services(price, duration_minutes)")
    .eq("id", onde.serviceId)
    .eq("shop_id", onde.shopId)
    .eq("professional_services.shop_id", onde.shopId)
    .eq("professional_services.professional_id", onde.professionalId ?? NENHUM_PROFISSIONAL);
  if (sinal) consulta = consulta.abortSignal(sinal);
  const { data, error } = await consulta.maybeSingle();
  if (error) return { ok: false, code: error.code };
  if (!data) return { ok: true, valor: null };
  const { name, professional_services: vinculos, ...servico } = data;
  return { ok: true, valor: { name, ...valorEfetivo(servico, vinculos?.[0]) } };
}
