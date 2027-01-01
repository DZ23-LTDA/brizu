/**
 * A equipe mudou a hora: o cliente recebe a hora nova, com ou sem conta (item 1.268, 20261124003529). A fila chama um minuto
 * depois; se a hora mudou de novo, este aviso se cala e vale o seguinte.
 */
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { horarioMudado } from "@/lib/atendimento/mensagens-whatsapp";
import {
  avisarPorUmCanal,
  type Desfecho,
  type Recado,
} from "@/lib/avisos/aviso-por-um-canal.server";
import { quandoDoHorario } from "@/lib/avisos/email-de-lembrete";

type Pedido = {
  eventoId: string;
  lojaId: string;
  atendimento: string;
  /** a última hora que o cliente soube; null quando um aviso anterior ainda estava a caminho */
  de: string | null;
  para: string;
};
type HoraNova = {
  telefone: string | null;
  cliente: string | null;
  profissional: string;
  estabelecimento: string;
  fuso: string;
};

async function ler(p: Pedido): Promise<Recado<null> | null> {
  const { data, error } = await supabaseAdmin.rpc("brizu_aviso_da_hora_nova", {
    _appointment_id: p.atendimento,
    _para: p.para,
  });
  // nada saiu ainda: a fila tenta de novo
  if (error) throw new Error("hora_nova_read_failed");
  if (!data) return null;
  const h = data as unknown as HoraNova;
  const agora = new Date();
  const para = quandoDoHorario(p.para, agora, h.fuso).completo;
  return {
    atendimento: p.atendimento,
    telefone: h.telefone,
    cliente: h.cliente,
    mensagem: (nome, aceitaResposta) =>
      horarioMudado({
        nome,
        loja: h.estabelecimento,
        de: p.de && quandoDoHorario(p.de, agora, h.fuso).completo,
        para,
        profissional: h.profissional,
        aceitaResposta,
      }),
    resumo: `Agora é ${para}, em ${h.estabelecimento}`,
    dito: null,
  };
}

export async function entregarAvisoDeHoraNova(p: Pedido): Promise<Desfecho | "calado"> {
  const r = await avisarPorUmCanal({ ...p, tipo: "hora-nova" }, () => ler(p));
  return r?.desfecho ?? "calado";
}
