/**
 * Remarcar e cancelar pela Sofia do WhatsApp (F27-4, fatia A).
 *
 * O banco (20261124003350 e 20261124002580) só age pelo item que o cliente confirmou,
 * se o horário for da ficha do TELEFONE desta conversa e ainda estiver como ele viu,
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

type Conversa = { shopId: string; conversaId: string };

type RespostaDaAgenda =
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
  if (motivo === "nao_encontrado" || motivo === "invalido")
    return { ok: false, error: "appointment_not_found" };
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

/**
 * Remarca ou cancela o item `posicao` da proposta que `mensagemId` confirmou (R64). O banco usa o
 * pedido GRAVADO e o telefone da conversa: daqui não vai nem horário nem identificador.
 */
export async function agirPelaProposta(
  conversa: Conversa,
  mensagemId: string,
  posicao: number,
): Promise<RespostaDaAgenda> {
  return traduzir(
    conversa,
    await supabaseAdmin.rpc("brizu_sofia_proposta_agir", {
      _shop_id: conversa.shopId,
      _conversation_id: conversa.conversaId,
      _mensagem_id: mensagemId,
      _posicao: posicao,
    }),
  );
}
