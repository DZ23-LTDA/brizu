/**
 * Traduz as recusas do banco ao assumir/devolver uma conversa
 * (assume_conversation e release_conversation) para um motivo claro na tela,
 * em vez do texto técnico em inglês. Cobre a corrida entre operadores: quem
 * clica em "Assumir" numa fila ainda não atualizada vê "outra pessoa já assumiu".
 */
export type ResultadoRecusa = { mensagem: string; atualizarFila: boolean };

const MOTIVOS: Array<{ trecho: string; mensagem: string; atualizarFila: boolean }> = [
  {
    trecho: "already assigned",
    mensagem: "Outra pessoa já assumiu esta conversa.",
    atualizarFila: true,
  },
  {
    trecho: "assigned to another user",
    mensagem: "Esta conversa está com outra pessoa.",
    atualizarFila: true,
  },
  {
    trecho: "conversation is closed",
    mensagem: "Esta conversa já foi encerrada.",
    atualizarFila: true,
  },
  {
    trecho: "conversation not found",
    mensagem: "Esta conversa não existe mais.",
    atualizarFila: true,
  },
  {
    trecho: "not authenticated",
    mensagem: "Sua sessão expirou. Entre de novo para continuar.",
    atualizarFila: false,
  },
  {
    trecho: "forbidden",
    mensagem: "Você não tem permissão para esta conversa.",
    atualizarFila: false,
  },
];

export function motivoRecusaConversa(erro: unknown, padrao: string): ResultadoRecusa {
  // O erro do banco pode chegar como Error, como texto ou como objeto
  // serializado ({ message }) vindo do server fn.
  const bruto =
    typeof erro === "string"
      ? erro
      : erro && typeof erro === "object" && "message" in erro
        ? String((erro as { message: unknown }).message ?? "")
        : "";
  const texto = bruto.toLowerCase();
  const achado = MOTIVOS.find((m) => texto.includes(m.trecho));
  return achado
    ? { mensagem: achado.mensagem, atualizarFila: achado.atualizarFila }
    : { mensagem: padrao, atualizarFila: false };
}
