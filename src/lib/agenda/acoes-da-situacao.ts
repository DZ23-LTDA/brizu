import { toUiStatus, type UiAppointmentStatus } from "@/lib/appointment-status";

/**
 * A tabela única das ações de um atendimento (A4). O detalhe da Agenda, o Quadro "Por situação" e o
 * Hoje derivam daqui: antes, cada tela repetia a sua regra e o mesmo atendimento tinha caminhos
 * diferentes (Hoje dizia "Chegou", o detalhe não).
 *
 * | Situação   | Principal | Secundárias       | Menu "⋯"                |
 * |------------|-----------|-------------------|-------------------------|
 * | Pendente   | Confirmar | Remarcar, QR      | Chegou, Faltou, Cancelar|
 * | Confirmado | Chegou    | Remarcar, QR, Comanda | Concluir, Faltou, Cancelar |
 * | Chegou     | Concluir  | Comanda, Desfazer chegada | Cancelar        |
 * | Concluído  | —         | Comanda           | —                       |
 * | Cancelado  | —         | —                 | —                       |
 * | Faltou     | —         | Desfazer falta    | —                       |
 *
 * "Chegou" (cliente que já fez o check-in) não oferece "Faltou": o banco recusa (ARRIVED) e a tela
 * não promete o que ele nega. "Faltou" pede confirmação antes de gravar (com a prévia da cobrança);
 * "Cancelar" grava direto, como antes da tabela: o plano (2.7) manda confirmar também o cancelamento, e
 * isso fica para uma fatia própria. Fora desta tabela ficam "Registrar cobrança" (falta com cobrança pendente) e "Repetir", que seguem
 * como estão.
 */
export type AcaoDoAtendimento =
  | "confirmar"
  | "chegou"
  | "concluir"
  | "remarcar"
  | "trocar-servico"
  | "qr"
  | "faltou"
  | "cancelar"
  | "comanda"
  | "desfazer-chegada"
  | "desfazer-falta";

type AcoesDaSituacao = {
  situacao: UiAppointmentStatus;
  /** a ação em destaque: no máximo uma por situação */
  principal: AcaoDoAtendimento | null;
  /** botões ao lado da principal */
  secundarias: AcaoDoAtendimento[];
  /** o que fica atrás do "⋯" */
  menu: AcaoDoAtendimento[];
};

export function acoesDaSituacao(atendimento: {
  status: string;
  checked_in_at?: string | null;
}): AcoesDaSituacao {
  const situacao = toUiStatus(atendimento.status, atendimento.checked_in_at);
  switch (situacao) {
    case "pending":
      return {
        situacao,
        principal: "confirmar",
        secundarias: ["remarcar", "trocar-servico", "qr"],
        menu: ["chegou", "faltou", "cancelar"],
      };
    case "confirmed":
      return {
        situacao,
        principal: "chegou",
        secundarias: ["remarcar", "trocar-servico", "qr", "comanda"],
        menu: ["concluir", "faltou", "cancelar"],
      };
    case "arrived":
      return {
        situacao,
        principal: "concluir",
        // na cadeira é que o cliente muda de ideia
        secundarias: ["comanda", "trocar-servico", "desfazer-chegada"],
        menu: ["cancelar"],
      };
    case "no_show":
      return { situacao, principal: null, secundarias: ["desfazer-falta"], menu: [] };
    case "completed":
      // só leitura, menos a cobrança: a comanda pode abrir depois de concluir
      return { situacao, principal: null, secundarias: ["comanda"], menu: [] };
    default:
      // cancelado: só leitura
      return { situacao, principal: null, secundarias: [], menu: [] };
  }
}
