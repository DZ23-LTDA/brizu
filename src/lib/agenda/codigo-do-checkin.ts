import { supabase } from "@/integrations/supabase/client";
import { buildPublicUrl } from "@/lib/infra/public-url";

export const ERRO_DO_CODIGO = "Não foi possível carregar o QR de chegada. Tente de novo.";
export const SEM_CODIGO = "Este horário ainda não tem QR de chegada.";

/**
 * O endereço do QR de chegada, ou null se o horário não tem código. Quem tem o código marca a chegada ou cancela sem entrar na
 * conta: a tabela não o entrega, e a função do banco só responde à equipe, nunca ao suporte (20261124003580).
 */
export async function lerEnderecoDoCheckin(appointmentId: string): Promise<string | null> {
  const { data, error } = await supabase.rpc("brizu_codigo_do_checkin", {
    _appointment_id: appointmentId,
  });
  if (error) throw new Error(ERRO_DO_CODIGO);
  return data ? buildPublicUrl(`/checkin/${data}`) : null;
}
