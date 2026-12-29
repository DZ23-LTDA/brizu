import { LISTA_DE_ESPERA } from "@/lib/comum/rotulos";

/**
 * A situação de quem está na lista de espera, calculada na hora: a linha fica "waiting" até alguém mudar, e o que
 * aconteceu depois (avisada, reservou, prazo acabou) sai dos próprios dados.
 */
export function situacaoNaFila(
  linha: Record<string, unknown>,
  reservou: boolean,
  agora: Date,
): string {
  const status = String(linha.status);
  if (status !== "waiting")
    return LISTA_DE_ESPERA[status as keyof typeof LISTA_DE_ESPERA] ?? status;
  if (reservou) return "Reservou";
  if (new Date(String(linha.window_end)) <= agora) return "Prazo encerrado";
  return linha.offered_at ? "Avisada, aguardando" : LISTA_DE_ESPERA.waiting;
}
