import { supabase } from "@/integrations/supabase/client";

/**
 * Medição de retorno (F27-7). Os totais vêm do banco
 * (brizu_medicao_de_retorno), que decide quem pode ler; nenhum nome chega aqui.
 */

export const PASSOS_DO_AGENDAMENTO = [
  ["booking_started", "Abriu o agendamento"],
  ["service_selected", "Escolheu o serviço"],
  ["professional_selected", "Escolheu o profissional"],
  ["date_selected", "Escolheu a data"],
  ["time_selected", "Escolheu o horário"],
  ["booking_completed", "Concluiu"],
] as const;

/** Abaixo disto a taxa balança demais para tirar conclusão. */
export const AMOSTRA_MINIMA = 10;

export type Medicao = {
  clientes: number;
  voltaram: number;
  passos: Partial<Record<(typeof PASSOS_DO_AGENDAMENTO)[number][0], number>>;
};

export async function lerMedicao(
  shopId: string,
  dias: number,
  cliente: typeof supabase = supabase,
): Promise<Medicao> {
  const { data, error } = await cliente.rpc("brizu_medicao_de_retorno", {
    _shop_id: shopId,
    _dias: dias,
  });
  if (error || !data) throw new Error("Não foi possível carregar a medição.");
  return data as unknown as Medicao;
}

/** Quanto do anterior chegou aqui; null quando não há anterior para comparar. */
export function parteDoAnterior(atual: number, anterior: number | undefined): number | null {
  return anterior ? Math.min(100, Math.round((atual / anterior) * 100)) : null;
}
