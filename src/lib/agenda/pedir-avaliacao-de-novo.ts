/**
 * "Pedir avaliação de novo" no detalhe do atendimento concluído (só a gestão): o que cada resposta do
 * servidor (sendPostServiceSurvey) quer dizer, em texto claro. O pedido marcado é "pedido em [data]":
 * vale tanto para o que foi enviado quanto para o de entrega incerta, então a tela nunca diz "enviado"
 * pela marca.
 */
import type { TextoDoRamo } from "@/lib/loja/ramos";

type Resposta = { sent?: boolean; skipped?: string } | null | undefined;

export type DesfechoDoPedido =
  | { tipo: "enviado"; texto: string }
  | { tipo: "nao_enviado"; texto: string }
  | { tipo: "incerto"; texto: string };

const SEM_WHATSAPP =
  "O WhatsApp do estabelecimento não está conectado agora. Conecte em Atendimento e tente de novo.";

const INSTAVEL =
  "Não foi possível falar com o WhatsApp do estabelecimento agora. Tente de novo em instantes.";

const textosDoMotivo = (doRamo: TextoDoRamo): Record<string, string> => ({
  not_completed: "O atendimento ainda não foi concluído.",
  already_sent: "O pedido já foi feito agora há pouco. Atualize a tela.",
  no_phone: doRamo("O cliente não tem telefone cadastrado."),
  invalid_phone: doRamo("O telefone do cliente não está num formato que o WhatsApp aceita."),
  no_client: doRamo("Este atendimento não tem ficha de cliente."),
  opt_out: doRamo("O cliente pediu para não receber mensagens."),
  envio_bloqueado: doRamo("O cliente pediu para não receber mensagens."),
  numero_saiu_da_conta: doRamo(
    "O telefone saiu da conta do cliente e pode ser de outra pessoa. Confirme o número na ficha antes de pedir.",
  ),
  portao_indisponivel: doRamo(
    "Não foi possível conferir se o cliente aceita mensagens agora. Tente de novo.",
  ),
  no_instance: SEM_WHATSAPP,
  not_connected: SEM_WHATSAPP,
  provider_not_configured: SEM_WHATSAPP,
  // não sabemos o estado do WhatsApp: só que a conferência falhou agora
  provider_unreachable: INSTAVEL,
  shop_not_found: INSTAVEL,
  status_check_failed: INSTAVEL,
});

const textoPedidoIncerto = (doRamo: TextoDoRamo) =>
  doRamo(
    "Não deu para confirmar se o pedido chegou ao cliente. Ele pode já ter recebido; confira com o cliente antes de pedir de novo.",
  );

export const TEXTO_PEDIDO_ENVIADO = "Pedido de avaliação enviado.";

/** A resposta do servidor → o que mostrar. Resposta desconhecida nunca vira "enviado". */
export function desfechoDoPedido(resposta: Resposta, doRamo: TextoDoRamo): DesfechoDoPedido {
  if (resposta?.sent === true) return { tipo: "enviado", texto: TEXTO_PEDIDO_ENVIADO };
  const motivo = resposta?.skipped ?? "";
  if (motivo === "send_error") return { tipo: "incerto", texto: textoPedidoIncerto(doRamo) };
  const textos = textosDoMotivo(doRamo);
  const texto = Object.hasOwn(textos, motivo) ? textos[motivo] : undefined;
  return {
    tipo: "nao_enviado",
    texto: texto ?? "Não foi possível pedir a avaliação agora. Tente de novo em instantes.",
  };
}

/** Resposta perdida (rede): o pedido pode ter saído, então não convida a repetir sem conferir. */
export const TEXTO_RESPOSTA_PERDIDA =
  "Não deu para confirmar se o pedido saiu. Confira a data do pedido na tela antes de tentar de novo.";

/** Erro lançado pelo servidor (sem permissão, rede) → texto. */
export function textoDoErroDoPedido(erro: unknown): string {
  const mensagem = erro instanceof Error ? erro.message : "";
  if (mensagem.startsWith("forbidden")) {
    return "Só a dona, o administrador e o gerente podem pedir a avaliação de novo.";
  }
  return TEXTO_RESPOSTA_PERDIDA;
}
