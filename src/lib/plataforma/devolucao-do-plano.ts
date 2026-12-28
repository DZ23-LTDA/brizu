/** O que a tela e o servidor da devolução de mensalidade têm em comum. */
export const ESCOLHAS = ["encerrar", "fim_do_periodo", "manter"] as const;
export type EscolhaDoPlano = (typeof ESCOLHAS)[number];

export type FaturaDoPlano = {
  id: string;
  pagaEm: string;
  inicio: string;
  fim: string;
  pagoCentavos: number;
  devolvidoCentavos: number;
  meio: string | null;
  /** paga o período de agora */
  atual: boolean;
  /** o que dá para escolher; vazio quando `bloqueio` diz por que não dá para devolver aqui */
  escolhas: EscolhaDoPlano[];
  bloqueio: string | null;
};

export type DevolucaoFeita = {
  id: string;
  fatura: string;
  valorCentavos: number;
  motivo: string;
  em: string;
  escolha: EscolhaDoPlano;
  situacao: string;
  /** o próximo passo, em palavras simples; nulo quando não há o que fazer */
  oQueFazer: string | null;
};

export type MensalidadesDaLoja = {
  faturas: FaturaDoPlano[];
  devolucoes: DevolucaoFeita[];
  pixDaWoovi: { id: string; pagoEm: string; pagoCentavos: number; devolvidoCentavos: number }[];
  horariosFuturos: number;
  /** há faturas além das mostradas */
  incompleta: boolean;
};

export type RespostaDaDevolucao =
  | { resultado: "reautenticar" }
  | { resultado: "recusada"; mensagem: string }
  | { resultado: "devolvida" | "em_andamento" | "em_conferencia" | "falta_o_plano"; id: string };
