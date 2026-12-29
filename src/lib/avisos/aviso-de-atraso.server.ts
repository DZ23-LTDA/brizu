/**
 * O aviso do atraso do profissional (item 1.266, 20261124003527): um por cliente, com todos os horários dele que
 * andaram. A fila chama um minuto depois do ajuste. O horário que mudou de novo sai deste aviso: o do ajuste seguinte
 * leva a hora certa. O desfecho fica anotado para o profissional saber quem não foi avisado.
 */
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { atrasoDoProfissional } from "@/lib/atendimento/mensagens-whatsapp";
import {
  avisarPorUmCanal,
  type Desfecho,
  type Recado,
} from "@/lib/avisos/aviso-por-um-canal.server";
import { formatDateLocal, formatTimeLocal } from "@/lib/comum/datetime";
import { logger } from "@/lib/infra/logger";
import { avisoDoFuso } from "@/lib/loja/fuso-da-loja";

type Pedido = {
  eventoId: string;
  lojaId: string;
  /** o que está na fila: os atendimentos desta pessoa que andaram no mesmo ajuste */
  horarios: { id: string; para: string }[];
};
type Atraso = {
  /** o primeiro que ainda vale */
  atendimento: string;
  horarios: { id: string; de: string; para: string }[];
  telefone: string | null;
  cliente: string | null;
  profissional: string;
  estabelecimento: string;
  fuso: string;
};

/** null quando todos os horários já mudaram de novo, caíram ou começaram. */
async function ler(p: Pedido): Promise<Recado<Pedido["horarios"]> | null> {
  const { data, error } = await supabaseAdmin.rpc("brizu_aviso_do_atraso", {
    _horarios: p.horarios,
  });
  // nada saiu ainda: a fila tenta de novo
  if (error) throw new Error("atraso_read_failed");
  if (!data) return null;
  const a = data as unknown as Atraso;
  const { fuso } = a;
  const horarios = a.horarios.map(({ de, para }) => ({
    de: formatTimeLocal(de, fuso),
    para: formatTimeLocal(para, fuso) + avisoDoFuso(para, fuso),
  }));
  const hoje = formatDateLocal(new Date(), fuso);
  return {
    atendimento: a.atendimento,
    telefone: a.telefone,
    cliente: a.cliente,
    mensagem: (nome, aceitaResposta) =>
      atrasoDoProfissional({
        nome,
        profissional: a.profissional,
        loja: a.estabelecimento,
        hoje: a.horarios.every((h) => formatDateLocal(h.para, fuso) === hoje),
        horarios,
        aceitaResposta,
      }),
    resumo: `${horarios.map((h) => `Das ${h.de} para as ${h.para}`).join(". ")} em ${a.estabelecimento}`,
    dito: a.horarios,
  };
}

export async function entregarAvisoDeAtraso(p: Pedido): Promise<Desfecho | "calado"> {
  const r = await avisarPorUmCanal({ ...p, tipo: "atraso" }, () => ler(p));
  if (!r) return "calado";
  const { desfecho } = r;

  // sem a anotação, o próximo aviso partiria de uma hora que o cliente já não tem: insiste enquanto o banco volta
  for (const espera of [0, 1_000, 5_000]) {
    if (espera) await new Promise((ok) => setTimeout(ok, espera));
    const { error } = await supabaseAdmin.rpc("brizu_anotar_aviso_do_atraso", {
      // um horário que caiu no caminho não conta como avisado
      _horarios: r.dito ?? p.horarios,
      _aviso: desfecho === "nada_saiu" ? "sem_canal" : desfecho,
    });
    if (!error) return desfecho;
  }
  // o aviso já saiu: devolver o evento à fila avisaria duas vezes
  logger.warn("[atraso] desfecho do aviso não gravado", { evento: p.eventoId });
  return desfecho;
}
