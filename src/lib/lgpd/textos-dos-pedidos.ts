/** Textos dos pedidos LGPD nas telas do cliente e do painel da loja. */
import { dataCurta } from "@/lib/lgpd/datas";
import { MARCA } from "@/lib/infra/marca";
import type { PedidoDaLoja, PedidoResumo } from "@/lib/lgpd/pedidos.functions";

/**
 * O prazo dos registros técnicos como a tela o leu: meses aprovados, null (ainda
 * não aprovado) ou "indisponivel" (a leitura falhou; a tela segue sem ele).
 */
export type PrazoLido = number | null | "indisponivel";

/**
 * Por quanto tempo ficam os registros técnicos e os consentimentos de uma ficha
 * anonimizada: o prazo APROVADO pela dona na plataforma (lgpd_prazo_aprovado),
 * em meses. Sem aprovação, ou sem conseguir ler, o texto não promete número.
 */
export function duracaoDosRegistros(meses: PrazoLido): string {
  if (meses === null) return "até o fim do prazo de guarda, que ainda está em definição";
  if (meses === "indisponivel")
    return "até o fim do prazo de guarda (não conseguimos mostrar o prazo agora)";
  return `por ${tempoEmMeses(meses)}`;
}

/** "5 anos", "1 ano", "18 meses", "1 mês". */
export function tempoEmMeses(meses: number): string {
  if (meses % 12 === 0) {
    const anos = meses / 12;
    return `${anos} ${anos === 1 ? "ano" : "anos"}`;
  }
  return `${meses} ${meses === 1 ? "mês" : "meses"}`;
}

/** O que a linha da loja diz sobre um pedido (semCadastro: a ficha ou a loja sumiu). */
export function textoDoPedido(
  p: PedidoResumo,
  mesesDosRegistros: PrazoLido,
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
      return (
        `A loja apagou seus dados em ${dataCurta(p.respondido_em ?? p.pedido_em)}. ` +
        "Ficam os registros de venda, sem identificar você (obrigação fiscal), e, como estão, os " +
        "registros técnicos e os consentimentos dos procedimentos, inclusive anotações feitas na " +
        `época, ${duracaoDosRegistros(mesesDosRegistros)}, como prova em caso de reclamação ` +
        "(LGPD art. 16, I; art. 7, VI; art. 8, §2)."
      );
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

/** O que a anonimização tira da ficha (a tela de confirmação da loja mostra). */
export const SAI_NA_ANONIMIZACAO = [
  "Nome, telefone, e-mail, aniversário e observações da ficha",
  "Conversas do WhatsApp com a pessoa, inclusive fotos e áudios",
  "Análises e previsões da assistente sobre a pessoa",
  "Fotos de antes e depois",
  "Pontos de fidelidade, grupos e lista de espera",
  "Textos livres de agendamentos, comandas e avaliações",
];

/** O que fica, sem nada que identifique a pessoa, e por quê (com o prazo aprovado, ou null). */
export function ficaNaAnonimizacao(mesesDosRegistros: PrazoLido): string[] {
  const duracao = duracaoDosRegistros(mesesDosRegistros);
  return [
    "Agendamentos, comandas, pagamentos, pacotes e assinaturas (registros de venda, por obrigação fiscal), como “Cliente removido”",
    `Anamnese, fichas técnicas (química, cor, mapeamentos e registros de cílios, sobrancelha e unha), procedimentos e consentimentos, como estão, inclusive o que estiver escrito neles: são a prova do que foi feito e do consentimento em caso de reclamação (LGPD art. 16, I; art. 7, VI; art. 8, §2). Ficam ${duracao}, como estão.`,
  ];
}

/** Linha extra do pedido aberto sozinho quando a pessoa apagou a conta. */
export const ORIGEM_CONTA_EXCLUIDA =
  "Pedido aberto quando o cliente excluiu a conta no Brizu: ele não acompanha pelo app.";
