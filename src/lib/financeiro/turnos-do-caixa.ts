/**
 * Os turnos do caixa (brizu_turnos_do_caixa, migração 20261124003539). O banco decide o que cada pessoa vê: a gestão, todos;
 * a recepção, o caixa aberto e os próprios. O valor que falta conferir não vem: quem recebe conta sem saber.
 */
import { supabase } from "@/integrations/supabase/client";
import { formatCents } from "@/lib/comum/format";

export type QuemRecebe = { conta: string; nome: string | null; voce: boolean };

export type Turno = {
  id: string;
  aberto: boolean;
  /** o dia da abertura, no estabelecimento (AAAA-MM-DD) */
  dia: string;
  /** aberto, e de um dia anterior */
  de_outro_dia: boolean;
  meu: boolean;
  de_quem: string | null;
  passado_por: string | null;
  contado_por: string | null;
  /** quem recebeu ainda não contou; num turno fechado, não contou nunca */
  aguarda: boolean;
  conferido_por: string | null;
  explicacao: string | null;
  passagem: { contado_cents: number; esperado_cents: number } | null;
  contagens: number | null;
  primeira_contagem_cents: number | null;
  pode_receber: QuemRecebe[];
};

export type DiaDoCaixa = {
  dia: string;
  fechados: number;
  abertos: number;
  diferenca_cents: number;
  passagem_cents: number;
};

export type TurnosDoCaixa = { gestao: boolean; turnos: Turno[]; dias: DiaDoCaixa[] };

export async function lerTurnosDoCaixa(loja: string): Promise<TurnosDoCaixa> {
  const { data, error } = await supabase.rpc("brizu_turnos_do_caixa", { _shop_id: loja });
  if (error) throw error;
  return data as unknown as TurnosDoCaixa;
}

export const nomeOu = (nome: string | null) => nome?.trim() || "Pessoa sem nome cadastrado";

/** Falta ou sobra, por extenso: o sinal de menos sozinho confunde quem lê com pressa. */
export function fraseDaDiferenca(centavos: number): string {
  if (centavos === 0) return "Sem diferença.";
  return `${centavos < 0 ? "Faltam" : "Sobram"} ${formatCents(Math.abs(centavos))}.`;
}
