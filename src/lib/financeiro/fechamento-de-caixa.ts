/**
 * Leitura ÚNICA da resposta de public.dz23_close_cash_session, usada pelo
 * Financeiro (closeCashSession, servidor) e por /admin/caixa (navegador). A
 * RPC trava a sessão, recalcula o esperado e grava o fechamento; quando ela
 * responde ok, o caixa JÁ está fechado (PLANO-BRIZU 2.3f e 2.3i):
 *  - ok com os dois valores: fechado, com o esperado e a diferença do banco;
 *  - ok sem algum deles: fechado com os valores indisponíveis — nunca "R$ 0,00"
 *    inventado nem erro (o operador tentaria fechar de novo);
 *  - ok false: recusado, com o motivo em português.
 */
export type ResultadoDoFechamento =
  | { tipo: "fechado"; expectedCents: number; differenceCents: number }
  | { tipo: "fechado_sem_valores" }
  | { tipo: "recusado"; motivo: string; mensagem: string };

type LinhaDoFechamento = {
  ok?: boolean | null;
  expected_cents?: number | null;
  difference_cents?: number | null;
  reason?: string | null;
};

const MENSAGENS_DE_RECUSA: Record<string, string> = {
  session_already_closed: "Este caixa já tinha sido fechado.",
  notes_too_long: "As observações passam de 500 caracteres.",
  session_not_found: "Caixa não encontrado.",
};

export const AVISO_FECHADO_SEM_VALORES =
  "Caixa fechado. O banco não devolveu o valor esperado: confira a diferença em Caixa.";

export function lerRespostaDoFechamento(data: unknown): ResultadoDoFechamento {
  const r = (Array.isArray(data) ? data[0] : data) as LinhaDoFechamento | null | undefined;
  if (!r?.ok) {
    const motivo = r?.reason ?? "desconhecido";
    return {
      tipo: "recusado",
      motivo,
      // só chave própria: "constructor" ou "toString" vindos da resposta não
      // viram uma função no lugar da mensagem
      mensagem: Object.prototype.hasOwnProperty.call(MENSAGENS_DE_RECUSA, motivo)
        ? MENSAGENS_DE_RECUSA[motivo]!
        : "Não foi possível fechar o caixa.",
    };
  }
  if (typeof r.expected_cents === "number" && typeof r.difference_cents === "number") {
    return {
      tipo: "fechado",
      expectedCents: r.expected_cents,
      differenceCents: r.difference_cents,
    };
  }
  return { tipo: "fechado_sem_valores" };
}
