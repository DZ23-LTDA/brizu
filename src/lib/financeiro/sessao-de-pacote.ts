/** Leituras do balcão sobre atendimento pago por pacote (20261124003430). Falha lança: não é "não há". */
import { supabase } from "@/integrations/supabase/client";
import type { ComprovanteDeSessao, SessaoDePacote } from "@/lib/comum/sessao-de-pacote";

export async function lerSessaoDaComanda(comandaId: string): Promise<SessaoDePacote | null> {
  const { data, error } = await supabase.rpc("brizu_sessao_da_comanda", { _comanda_id: comandaId });
  if (error) throw error;
  return data as unknown as SessaoDePacote | null;
}

/** Só se há o que mostrar, sem montar o papel. */
export async function haSessaoPelaEquipe(agendamentoId: string): Promise<boolean> {
  const { data, error } = await supabase.rpc("brizu_ha_sessao_pela_equipe", {
    _appointment_id: agendamentoId,
  });
  if (error) throw error;
  return data === true;
}

export async function lerSessaoPelaEquipe(
  agendamentoId: string,
): Promise<ComprovanteDeSessao | null> {
  const { data, error } = await supabase.rpc("brizu_sessao_pela_equipe", {
    _appointment_id: agendamentoId,
  });
  if (error) throw error;
  return data as unknown as ComprovanteDeSessao | null;
}
