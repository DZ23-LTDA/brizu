import { supabase } from "@/integrations/supabase/client";
import { formatTimeBR } from "@/lib/comum/format";
import { ehConflitoDeGravacao } from "@/lib/clientes/conciliacao-de-telefones";

/** Horários marcados sem entrar na conta, com o número de quem já tem conta (3411). As regras moram no banco. */
type HorarioAConferir = {
  id: string;
  inicio: string;
  servico: string | null;
  /** por que não dá para mover; null = dá */
  motivo: string | null;
  liberaEm: string | null;
};

export const chaveDosHorarios = (fichaId: string) => ["horarios-a-conferir", fichaId] as const;

export async function lerHorariosAConferir(fichaId: string): Promise<HorarioAConferir[]> {
  const { data, error } = await supabase.rpc("brizu_horarios_da_ficha_a_conferir", {
    _ficha: fichaId,
  });
  if (error) throw error;
  return (data ?? []).map((h) => ({
    id: h.horario,
    inicio: h.inicio,
    servico: h.servico,
    motivo: h.motivo,
    liberaEm: h.libera_em,
  }));
}

/** Um por vez: cada horário é uma transação inteira. Devolve quantos passaram; o erro interrompe. */
export async function moverHorarios(ids: string[], para: string): Promise<number> {
  for (const id of ids) {
    const { error } = await supabase.rpc("brizu_mover_horario_para_a_ficha", {
      _appointment_id: id,
      _para: para,
    });
    if (error) throw error;
  }
  return ids.length;
}

const MOTIVOS: Record<string, string> = {
  pagamento_aberto: "O pagamento ainda está aberto. Dá para passar quando ele terminar.",
  falta_cobrada: "A falta deste horário já foi cobrada, por isso ele fica nesta ficha.",
  usa_pacote: "Usa um pacote desta ficha, por isso não pode ser passado.",
  registro_tecnico:
    "Este atendimento já tem registro técnico, que não pode ser alterado, por isso ele fica nesta ficha.",
  usa_pontos: "Os pontos deste horário já foram usados, por isso ele fica nesta ficha.",
};

export function motivoNaTela(h: HorarioAConferir, fuso: string): string {
  if (h.motivo === "pago_ha_pouco" && h.liberaEm)
    return `Pago há pouco: quem pagou ainda pode estar com o comprovante aberto. Dá para passar a partir das ${formatTimeBR(h.liberaEm, fuso)}.`;
  return MOTIVOS[h.motivo ?? ""] ?? "Este horário não pode ser passado agora.";
}

export function mensagemDoMover(erro: unknown): string {
  if (ehConflitoDeGravacao(erro)) return "Outra pessoa mexeu nesse horário agora. Tente de novo.";
  const texto = String((erro as { message?: unknown } | null)?.message ?? "");
  const motivo = /horario_nao_move_(\w+)/.exec(texto)?.[1];
  if (motivo) return MOTIVOS[motivo] ?? "Este horário não pode ser passado agora.";
  if (/loja_somente_leitura/.test(texto))
    return "Este estabelecimento está em modo leitura: o plano precisa estar em dia para passar horários.";
  if (/sem_permissao/.test(texto)) return "Só a gestão e a recepção podem passar horários.";
  if (/horario_mudou|ficha_de_destino_nao_serve/.test(texto))
    return "O horário ou a ficha mudou. Confira a lista de novo.";
  return "Não foi possível passar o horário. Tente de novo.";
}
