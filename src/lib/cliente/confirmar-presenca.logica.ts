/**
 * "Vou comparecer" pela conta do cliente. A decisão (posse, estado do horário,
 * idempotência) mora no banco, em public.brizu_confirmar_presenca_do_cliente
 * (20261124003151): posse pelo predicado único eh_agendamento_do_usuario, linha
 * travada, nenhum link criado. Aqui só ficam o que o servidor faz em volta (anônimo
 * recusado, limite por usuário) e a tradução da resposta do banco, sem rede, para
 * os testes exercitarem cada ramo.
 */
export type RespostaDaPresenca =
  | { ok: true }
  | { ok: false; motivo: "nao_encontrado" | "encerrado" | "somente_leitura" };

export type FontesDaPresenca = {
  /** false = limite por usuário estourado */
  limitar: () => Promise<boolean>;
  /** a função do banco, com a sessão do usuário */
  confirmar: (id: string) => Promise<string>;
};

/** confirmada | ja_confirmada | encerrado | somente_leitura | nao_encontrado → a resposta da tela; outro texto é erro. */
export function respostaDaPresenca(texto: string): RespostaDaPresenca {
  switch (texto) {
    case "confirmada":
    case "ja_confirmada":
      return { ok: true };
    case "encerrado":
    case "somente_leitura":
    case "nao_encontrado":
      return { ok: false, motivo: texto };
    default:
      throw new Error("presenca_resposta_inesperada");
  }
}

export async function confirmarPresenca(
  appointmentId: string,
  userId: string | null | undefined,
  fontes: FontesDaPresenca,
): Promise<RespostaDaPresenca> {
  // anônimo: o middleware já recusa; aqui é a segunda trava
  if (!userId) throw new Error("nao_autenticado");
  if (!(await fontes.limitar())) throw new Error("rate_limit_exceeded");
  return respostaDaPresenca(await fontes.confirmar(appointmentId));
}
