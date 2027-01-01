/** O recibo da comanda na conta do cliente (20261124003430): só de quem fez o agendamento com a conta. */
import { supabase } from "@/integrations/supabase/client";
import { reciboDosDados, type ReciboLido } from "@/lib/financeiro/cupom";
import type { ComprovanteDeSessao } from "@/lib/comum/sessao-de-pacote";

/** null = não há recibo para esta conta. Falha de leitura lança: não é o mesmo que "não há". */
export async function lerMeuRecibo(agendamentoId: string): Promise<ReciboLido | null> {
  const { data, error } = await supabase.rpc("brizu_meu_recibo", {
    _appointment_id: agendamentoId,
  });
  if (error) throw error;
  return data === null ? null : reciboDosDados(data, agendamentoId);
}

export async function lerMinhaSessao(agendamentoId: string): Promise<ComprovanteDeSessao | null> {
  const { data, error } = await supabase.rpc("brizu_minha_sessao", {
    _appointment_id: agendamentoId,
  });
  if (error) throw error;
  return data as unknown as ComprovanteDeSessao | null;
}

/** Quais destes agendamentos têm recibo. Falha devolve conjunto vazio: o botão é um extra. */
export function agendamentosComRecibo(ids: string[]): Promise<Set<string>> {
  return emBlocos("brizu_meus_recibos", ids);
}

/** Quais destes têm comprovante de sessão de pacote. */
export function agendamentosComSessao(ids: string[]): Promise<Set<string>> {
  return emBlocos("brizu_minhas_sessoes", ids);
}

async function emBlocos(
  funcao: "brizu_meus_recibos" | "brizu_minhas_sessoes",
  ids: string[],
): Promise<Set<string>> {
  const unicos = [...new Set(ids)];
  if (unicos.length === 0) return new Set();
  const com = new Set<string>();
  for (let i = 0; i < unicos.length; i += 100) {
    const { data, error } = await supabase.rpc(funcao, {
      _ids: unicos.slice(i, i + 100),
    });
    if (error || !Array.isArray(data)) return new Set();
    for (const id of data) com.add(id);
  }
  return com;
}
