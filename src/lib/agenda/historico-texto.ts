import { diaNaLoja, hojeNaLoja, horarioNaLoja } from "@/lib/shop-clock";
import { textoOuApagado } from "@/lib/lgpd/texto-apagado";
import { textoDoRamo, type TextoDoRamo } from "@/lib/loja/ramos";

/** Uma linha do histórico como a função brizu_historico_do_atendimento a devolve (nunca traz o uuid de quem fez). */
export type LinhaDoHistorico = {
  criado_em: string;
  evento: string;
  de: string | null;
  para: string | null;
  /** nome de quem fez ("Equipe" se a pessoa não tem nome); NULL = o sistema ou o servidor */
  quem: string | null;
  /** quem fez é o cliente do atendimento (a conta dele), não alguém da equipe, atual ou antiga */
  quem_e_cliente?: boolean | null;
  origem: string;
  motivo: string | null;
  /** nos eventos de horário em que o PROFISSIONAL mudou: os nomes de antes e de depois (nunca o uuid) */
  de_profissional?: string | null;
  para_profissional?: string | null;
  /** o horário também mudou (só nos eventos de horário) */
  mudou_horario?: boolean | null;
};

const SITUACAO: Record<string, string> = {
  pending: "Marcado como pendente",
  confirmed: "Confirmado",
  completed: "Concluído",
  canceled: "Cancelado",
  no_show: "Falta marcada",
};

/** O que aconteceu, em português do dia a dia (sem o "por quem" e sem a hora). */
function oQueAconteceu(l: LinhaDoHistorico, doRamo: TextoDoRamo): string {
  switch (l.evento) {
    case "checkin":
      return l.origem === "checkin_qr"
        ? doRamo("Chegada pelo QR do cliente")
        : "Chegada registrada";
    case "desfazer_chegada":
      return "Chegada desfeita";
    case "horario":
      if (l.de_profissional && l.para_profissional) {
        const troca = `Profissional trocado de ${l.de_profissional} para ${l.para_profissional}`;
        return l.mudou_horario ? `${troca} e horário alterado` : troca;
      }
      return l.quem_e_cliente ? "Remarcado" : "Horário alterado";
    case "pacote":
      return "Sessão do pacote usada";
    case "pacote_estorno":
      return "Sessão do pacote devolvida";
    case "preco":
      return "Valor final definido";
    case "servico":
      return "Serviço trocado";
    case "aviso_segurado":
      return "Mensagem não enviada";
    case "ficha":
      return "Passado para a ficha certa";
    case "recorrencia":
      return "Repetição criada";
    case "status":
      if (l.origem === "desfazer_falta") return "Falta desfeita";
      if (l.origem === "desfazer_conclusao") return "Conclusão desfeita";
      return (l.para && SITUACAO[l.para]) || "Situação alterada";
    default:
      return "Atendimento alterado";
  }
}

/**
 * "Falta marcada por Ana, 14:32" (e, em outro dia, "Falta marcada por Ana, 21/12 14:32"; com motivo, "… — motivo").
 * Sem pessoa (NULL), "pelo sistema". A hora é a da loja (`fuso`), não a do navegador.
 */
export function textoDoHistorico(
  l: LinhaDoHistorico,
  fuso: string,
  hoje: string = hojeNaLoja(new Date(), fuso),
  doRamo: TextoDoRamo = textoDoRamo(null),
): string {
  const quem = l.quem
    ? ` por ${l.quem}${l.quem_e_cliente ? doRamo(" (cliente)") : ""}`
    : " pelo sistema";
  const dia = diaNaLoja(l.criado_em, fuso);
  const [, m, d] = dia.split("-");
  const hora = horarioNaLoja(l.criado_em, fuso);
  const quando = dia === hoje ? hora : `${d}/${m} ${hora}`;
  const motivo = l.motivo?.trim() ? ` — ${textoOuApagado(l.motivo.trim())}` : "";
  return `${oQueAconteceu(l, doRamo)}${quem}, ${quando}${motivo}`;
}
