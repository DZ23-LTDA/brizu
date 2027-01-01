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
      return `${p.pela_plataforma ? "O Brizu recusou em " : "A loja recusou em "}${dataCurta(p.respondido_em ?? p.prazo_em)}${p.motivo_recusa ? `: ${p.motivo_recusa}` : "."}`;
    case "cancelado":
      return `Você cancelou o pedido em ${dataCurta(p.respondido_em ?? p.pedido_em)}.`;
    case "anonimizado":
      return (
        (p.pela_plataforma
          ? `O Brizu apagou seus dados em ${dataCurta(p.respondido_em ?? p.pedido_em)}, porque ninguém da gestão do estabelecimento tinha acesso. `
          : `A loja apagou seus dados em ${dataCurta(p.respondido_em ?? p.pedido_em)}. `) +
        "Ficam os registros de venda, sem identificar você (obrigação fiscal), e, como estão, os " +
        "registros técnicos e os consentimentos dos procedimentos, inclusive anotações feitas na " +
        `época, ${duracaoDosRegistros(mesesDosRegistros)}, como prova em caso de reclamação ` +
        "(LGPD art. 16, I; art. 7, VI; art. 8, §2)."
      );
    case "atendido":
      return `Pedido atendido em ${dataCurta(p.respondido_em ?? p.pedido_em)}.`;
    case "encerrado":
      return `Pedido encerrado em ${dataCurta(p.respondido_em ?? p.pedido_em)}: seu cadastro nesta loja foi apagado ou passou a outra conta.`;
  }
}

export const ROTULO: Record<PedidoDaLoja["situacao"], string> = {
  aberto: "Recebido",
  recusado: "Recusado",
  cancelado: "Cancelado pelo cliente",
  anonimizado: "Dados apagados",
  atendido: "Corrigido",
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

export const ORIGEM_BALCAO =
  "Pedido registrado no estabelecimento. A pessoa não acompanha pelo app: avise quando responder.";
export const ORIGEM_TELEFONE =
  "Pedido feito na página do Brizu, com o número confirmado. O número pode ter mudado de dono: confira quem é antes de atender. A pessoa não acompanha pelo app: avise quando responder.";

/** A gestão recuperou o acesso enquanto a plataforma respondia. */
export const GESTAO_VOLTOU =
  "Alguém da gestão voltou a ter acesso. Quem responde é o estabelecimento.";

/** No pedido que a plataforma respondeu: quem foi, e por quê, se a gestão mudou ou foi bloqueada depois do pedido. */
export function respostaDaPlataforma(p: PedidoDaLoja): string | null {
  if (!p.pela_plataforma) return null;
  const base = "Respondido pelo Brizu, porque ninguém da gestão tinha acesso.";
  return p.plataforma_justificativa ? `${base} Justificativa: ${p.plataforma_justificativa}` : base;
}

/** Depois de responder a quem não acompanha pelo app. */
export const AVISE_A_PESSOA = "Resposta registrada. Avise a pessoa: ela não acompanha pelo app.";

/** Quem mais está ligado à ficha do pedido (o responsável pede, e o filho tem ficha com o mesmo número). */
export function outrasPessoasDoPedido(
  p: Pick<PedidoDaLoja, "outras_fichas" | "atendidos" | "horarios_sem_nome">,
): string[] {
  const textos: string[] = [];
  if (p.outras_fichas > 0)
    textos.push(
      p.outras_fichas === 1
        ? "Há outra ficha com este número. Ela não é apagada junto."
        : `Há outras ${p.outras_fichas} fichas com este número. Elas não são apagadas junto.`,
    );
  // quem saiu da lista da ficha ainda pode ter horário marcado
  if (p.atendidos > 0 || p.horarios_sem_nome > 0)
    textos.push("Esta ficha também agenda para outras pessoas. Os nomes delas são apagados junto.");
  if (p.horarios_sem_nome > 0)
    textos.push(
      p.horarios_sem_nome === 1
        ? "Há 1 horário futuro marcado para elas. Ele continua na agenda, sem o nome."
        : `Há ${p.horarios_sem_nome} horários futuros marcados para elas. Eles continuam na agenda, sem o nome.`,
    );
  return textos;
}

/** Texto legal aprovado pela dona em 01/01/2027: não mudar sem ela. */
export const VI_O_DOCUMENTO = "Vi um documento com foto. Não guarde a foto nem o número.";
