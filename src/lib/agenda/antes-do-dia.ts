import { diaNaLoja, rotuloDia } from "@/lib/shop-clock";

/** "5 de janeiro", no relógio do estabelecimento. */
export const diaPorExtenso = (inicio: string, fuso: string) =>
  rotuloDia(diaNaLoja(inicio, fuso), { day: "numeric", month: "long" });

/** A recusa a quem só atende (DAY_NOT_REACHED). Sem o início à mão, a frase não inventa o dia. */
export function mensagemAntesDoDia(inicio: string | undefined, fuso: string): string {
  return `${
    inicio
      ? `Este atendimento é de ${diaPorExtenso(inicio, fuso)}. Você poderá concluir a partir desse dia.`
      : "Este atendimento só pode ser concluído a partir do dia dele."
  } Se já atendeu, peça à recepção ou à gerência para concluir.`;
}
