/**
 * Remarcar e cancelar pela Sofia do WhatsApp (F27-4, fatia A).
 *
 * O identificador do horário vem do modelo, então não prova nada. O banco
 * (20261124002580) só age se o horário for da ficha do TELEFONE desta conversa,
 * conferindo e gravando na mesma transação, com as regras do link sem conta.
 * Aqui só se traduz a resposta.
 */
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import {
  MENSAGEM_ENCAMINHADO_PARA_EQUIPE,
  MENSAGEM_TENTE_DE_NOVO,
  encaminharParaEquipe,
} from "@/lib/atendimento/ficha-pelo-whatsapp.server";
import {
  respostaLojaSemAgendamento,
  type RespostaLojaSemAgendamento,
} from "@/lib/sofia/sofia-loja-somente-leitura.server";

export type Conversa = { shopId: string; conversaId: string; telefone: string };

export type RespostaDaAgenda =
  | { ok: true; jaEstavaCancelado?: boolean }
  | { ok: false; error: string; message?: string }
  | RespostaLojaSemAgendamento;

/** O banco recusa e quem resolve é uma pessoa, como no link. */
const COM_A_EQUIPE = [
  "janela",
  "reschedule_window_closed",
  "pago_online",
  "iniciado",
  "limite",
  "telefone_ambiguo",
];

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const NAO_ENCONTRADO = { ok: false, error: "appointment_not_found" } as const;

async function traduzir(
  conversa: Conversa,
  resposta: { data: unknown; error: { code?: string } | null },
): Promise<RespostaDaAgenda> {
  const { data, error } = resposta;
  // impasse de travas (40P01): nada foi gravado
  if (error) return { ok: false, error: error.code === "40P01" ? "try_again" : "internal_error" };
  const motivo = String(data);
  if (motivo === "cancelado" || motivo === "remarcado") return { ok: true };
  if (motivo === "ja_cancelado") return { ok: true, jaEstavaCancelado: true };
  // alheio e inexistente respondem igual
  if (motivo === "nao_encontrado" || motivo === "invalido") return NAO_ENCONTRADO;
  if (motivo === "loja_indisponivel") {
    return respostaLojaSemAgendamento(conversa.shopId, conversa.conversaId);
  }
  // horário ocupado, fora do expediente etc.: o modelo oferece outro
  if (!COM_A_EQUIPE.includes(motivo)) return { ok: false, error: motivo };
  const marcada = await encaminharParaEquipe(conversa.shopId, conversa.conversaId, motivo);
  const frase = marcada ? MENSAGEM_ENCAMINHADO_PARA_EQUIPE : MENSAGEM_TENTE_DE_NOVO;
  return {
    ok: false,
    error: "precisa_da_equipe",
    message: `Responda ao cliente exatamente isto, sem acrescentar nada: "${frase}"`,
  };
}

export async function cancelarPeloWhatsApp(
  conversa: Conversa,
  appointmentId: string,
  motivo?: string | null,
): Promise<RespostaDaAgenda> {
  if (!UUID.test(appointmentId)) return NAO_ENCONTRADO;
  return traduzir(
    conversa,
    await supabaseAdmin.rpc("brizu_whatsapp_cancelar", {
      _shop_id: conversa.shopId,
      _telefone: conversa.telefone,
      _appointment_id: appointmentId,
      _motivo: motivo ?? undefined,
    }),
  );
}

export async function remarcarPeloWhatsApp(
  conversa: Conversa,
  appointmentId: string,
  inicio: string,
): Promise<RespostaDaAgenda> {
  if (!UUID.test(appointmentId)) return NAO_ENCONTRADO;
  const quando = new Date(inicio);
  if (Number.isNaN(quando.getTime())) return { ok: false, error: "invalid_datetime" };
  return traduzir(
    conversa,
    await supabaseAdmin.rpc("brizu_whatsapp_remarcar", {
      _shop_id: conversa.shopId,
      _telefone: conversa.telefone,
      _appointment_id: appointmentId,
      _starts_at: quando.toISOString(),
    }),
  );
}
