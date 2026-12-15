/** Textos dos pedidos LGPD nas telas do cliente e do painel da loja. */
import { dataCurta } from "@/lib/lgpd/datas";
import { MARCA } from "@/lib/marca";
import type { PedidoDaLoja, PedidoResumo } from "@/lib/lgpd/pedidos.functions";

/** O que a linha da loja diz sobre um pedido (semCadastro: a ficha ou a loja sumiu). */
export function textoDoPedido(
  p: PedidoResumo,
  agora: Date = new Date(),
  semCadastro = false,
): string {
  switch (p.situacao) {
    case "aberto":
      // sem ficha, os dados daquela loja já foram apagados com ela
      if (semCadastro) {
        return "Seu cadastro nesta loja foi apagado ou passou a outra conta. Você pode encerrar este pedido.";
      }
      return new Date(p.prazo_em).getTime() < agora.getTime()
        ? `A loja não respondeu até ${dataCurta(p.prazo_em)}. Fale com a loja ou escreva para ${MARCA.emailContato}.`
        : `Pedido recebido. A loja tem até ${dataCurta(p.prazo_em)} para responder.`;
    case "recusado":
      return `A loja recusou em ${dataCurta(p.respondido_em ?? p.prazo_em)}${p.motivo_recusa ? `: ${p.motivo_recusa}` : "."}`;
    case "cancelado":
      return `Você cancelou o pedido em ${dataCurta(p.respondido_em ?? p.pedido_em)}.`;
    case "anonimizado":
      return `A loja apagou seus dados em ${dataCurta(p.respondido_em ?? p.pedido_em)}.`;
    case "encerrado":
      return `Pedido encerrado em ${dataCurta(p.respondido_em ?? p.pedido_em)}: seu cadastro nesta loja foi apagado ou passou a outra conta.`;
  }
}

export const ROTULO: Record<PedidoDaLoja["situacao"], string> = {
  aberto: "Recebido",
  recusado: "Recusado",
  cancelado: "Cancelado pelo cliente",
  anonimizado: "Dados apagados",
  encerrado: "Encerrado (cadastro apagado ou de outra conta)",
};

export function linhaDoPedido(p: PedidoDaLoja): string {
  if (p.situacao === "aberto") {
    return `Recebido em ${dataCurta(p.pedido_em)}. Prazo para responder: ${dataCurta(p.prazo_em)}.`;
  }
  if (p.situacao === "recusado") {
    return `Recusado em ${dataCurta(p.respondido_em ?? p.pedido_em)}${p.motivo_recusa ? `: ${p.motivo_recusa}` : "."}`;
  }
  return `${ROTULO[p.situacao]} em ${dataCurta(p.respondido_em ?? p.pedido_em)}.`;
}
