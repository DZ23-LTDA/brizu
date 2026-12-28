/**
 * Bloqueio do número da ficha (3436): a pessoa deixa de marcar sozinha neste estabelecimento, pela página e pela Sofia.
 * Quem decide o que cada papel vê é o banco: a recepção recebe só `bloqueado`, sem motivo nem validade.
 */
import { supabase } from "@/integrations/supabase/client";

/** Lista fechada, sem texto livre: ninguém escreve aqui um dado sensível sobre o cliente. */
export const MOTIVOS_DO_BLOQUEIO = {
  faltas: "Faltas",
  reservas_falsas: "Reservas falsas",
  conduta: "Conduta",
  outro: "Outro",
} as const;
export type MotivoDoBloqueio = keyof typeof MOTIVOS_DO_BLOQUEIO;

export type BloqueioDaFicha = {
  bloqueado: boolean;
  podeMudar: boolean;
  motivo: MotivoDoBloqueio | null;
  valeAte: string | null;
};

const ehMotivo = (v: unknown): v is MotivoDoBloqueio =>
  typeof v === "string" && Object.hasOwn(MOTIVOS_DO_BLOQUEIO, v);

export function lerBloqueio(bruto: unknown): BloqueioDaFicha | null {
  if (bruto === null || typeof bruto !== "object") return null;
  const o = bruto as Record<string, unknown>;
  if (typeof o.bloqueado !== "boolean") return null;
  return {
    bloqueado: o.bloqueado,
    podeMudar: o.pode_mudar === true,
    motivo: ehMotivo(o.motivo) ? o.motivo : null,
    valeAte: typeof o.vale_ate === "string" ? o.vale_ate : null,
  };
}

/** NULL = quem pergunta não edita a ficha (a tela não mostra nada). */
export async function bloqueioDaFicha(fichaId: string) {
  const { data, error } = await supabase.rpc("brizu_bloqueio_da_ficha", { _client: fichaId });
  if (error) throw error;
  return lerBloqueio(data);
}

/** `motivo` nulo desbloqueia; bloquear de novo renova a validade. */
export async function mudarBloqueio(fichaId: string, motivo: MotivoDoBloqueio | null) {
  const { data, error } = await supabase.rpc("brizu_bloquear_ficha", {
    _client: fichaId,
    _motivo: motivo,
  });
  const depois = lerBloqueio(data);
  if (error || !depois) throw error ?? new Error("bloqueio_sem_resposta");
  return depois;
}
