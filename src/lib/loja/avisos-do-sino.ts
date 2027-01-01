import { supabase } from "@/integrations/supabase/client";
import {
  AVISO_SEM_AUDIOS,
  AVISO_SEM_CONTATOS_NOVOS,
  AVISO_TETO_DO_MES,
  inicioDoMesDoTeto,
} from "@/lib/sofia/teto-da-ia";

/** O banco decide quem recebe cada aviso; o de muita reserva já vem só das últimas 24 horas (20261124003436). */
export async function avisosDoSino(shopId: string, agora: Date = new Date()) {
  const { data, error } = await supabase.rpc("brizu_avisos_do_sino", { _shop_id: shopId });
  if (error) throw error;
  const inicioDoMes = Date.parse(inicioDoMesDoTeto(agora));
  const nesteMes = (tipo: string) =>
    data.some((a) => a.tipo === tipo && Date.parse(a.criado_em) >= inicioDoMes);
  const sofiaNoTeto = nesteMes(AVISO_TETO_DO_MES);
  return {
    sofiaNoTeto,
    // no limite inteiro ela não responde ninguém: os avisos de limite parcial deixam de valer
    sofiaSemContatosNovos: !sofiaNoTeto && nesteMes(AVISO_SEM_CONTATOS_NOVOS),
    sofiaSemAudios: !sofiaNoTeto && nesteMes(AVISO_SEM_AUDIOS),
    muitaReserva: data.some((a) => a.tipo === "reserva.muitas_sem_conta"),
    confirmacaoSuspensa: data.some((a) => a.tipo === "reserva.confirmacao_suspensa"),
  };
}
