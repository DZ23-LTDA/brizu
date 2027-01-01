/**
 * G6, item 8: antes de pagar o sinal, o cliente vê até quando o horário fica
 * reservado, com o horário REAL da reserva (payment_hold_until), nunca um número
 * fixo inventado.
 *
 * A consulta é a mesma da tela de pagamento (POST /api/public/agendamento-pagamento,
 * acao "consultar", com o token de posse que a tela escolhe pela chave ?p= da URL),
 * e devolve também `reservadoAte` do agendamento DESSE token. Os erros seguem o
 * contrato de `pedir` em pagamento-agendamento.ts: "LIMITE" no 429, senão o código
 * da rota (ex.: "TOKEN_INVALIDO") ou "HTTP_<status>".
 */
import type { SituacaoDoPagamento } from "@/lib/financeiro/pagamento-agendamento";

export async function consultarPagamentoEReserva(token: string): Promise<{
  situacao: SituacaoDoPagamento;
  /** no relógio DESTE aparelho: descontada a diferença para o do servidor */
  reservadoAte: string | null;
  /** o servidor confirma que nenhuma cobrança saiu nem está em andamento */
  nadaCobrado: boolean;
}> {
  const resp = await fetch("/api/public/agendamento-pagamento", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ token, acao: "consultar" }),
  });
  const json = (await resp.json().catch(() => null)) as {
    ok?: boolean;
    code?: string;
    data?: {
      situacao?: SituacaoDoPagamento;
      reservadoAte?: string | null;
      agora?: string;
      nadaCobrado?: boolean;
    };
  } | null;
  if (!resp.ok || !json?.ok || !json.data?.situacao) {
    throw new Error(resp.status === 429 ? "LIMITE" : (json?.code ?? `HTTP_${resp.status}`));
  }
  const bruto = json.data.reservadoAte;
  const ate = typeof bruto === "string" ? Date.parse(bruto) : NaN;
  // o que a tela mostra é quanto falta: relógio errado no aparelho não muda a conta
  const noServidor = Date.parse(json.data.agora ?? "");
  const desvio = Number.isFinite(noServidor) ? Date.now() - noServidor : 0;
  return {
    situacao: json.data.situacao,
    reservadoAte: Number.isFinite(ate) ? new Date(ate + desvio).toISOString() : null,
    nadaCobrado: json.data.nadaCobrado === true,
  };
}

export type FaseDoPrazo = "sem_prazo" | "correndo" | "cinco" | "um" | "acabou";

/** O leitor de tela ouve o prazo quando a fase muda: ao abrir, aos 5 minutos, a 1 e no fim. */
export function faseDoPrazo(reservadoAte: string | null, agoraMs: number): FaseDoPrazo {
  const ate = reservadoAte ? Date.parse(reservadoAte) : NaN;
  if (!Number.isFinite(ate)) return "sem_prazo";
  const falta = ate - agoraMs;
  if (falta <= 0) return "acabou";
  if (falta <= 60_000) return "um";
  return falta <= 5 * 60_000 ? "cinco" : "correndo";
}

/**
 * Texto do prazo da reserva: quanto falta, nunca a hora (o aparelho pode estar em outro fuso).
 * Sem prazo conhecido (inclusive quando a leitura falhou) não promete reserva nenhuma. Vencido,
 * só diz que nada foi cobrado se o servidor tiver confirmado DEPOIS do fim do prazo.
 */
export function textoDaReserva(
  reservadoAte: string | null,
  agoraMs: number,
  nadaCobrado = false,
): string {
  const ate = reservadoAte ? Date.parse(reservadoAte) : NaN;
  if (!Number.isFinite(ate)) return "Conclua o pagamento para garantir o agendamento.";
  if (ate <= agoraMs) {
    return nadaCobrado
      ? "O prazo para pagar acabou e o horário foi liberado. Nada foi cobrado."
      : "O prazo para pagar acabou. Estamos conferindo o seu pagamento.";
  }
  const minutos = Math.max(1, Math.ceil((ate - agoraMs) / 60_000));
  const faltam = minutos === 1 ? "Falta 1 minuto" : `Faltam ${minutos} minutos`;
  return `${faltam} para pagar. Depois disso, o horário volta a ficar livre.`;
}
