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

export async function consultarPagamentoEReserva(
  token: string,
): Promise<{ situacao: SituacaoDoPagamento; reservadoAte: string | null }> {
  const resp = await fetch("/api/public/agendamento-pagamento", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ token, acao: "consultar" }),
  });
  const json = (await resp.json().catch(() => null)) as {
    ok?: boolean;
    code?: string;
    data?: { situacao?: SituacaoDoPagamento; reservadoAte?: string | null };
  } | null;
  if (!resp.ok || !json?.ok || !json.data?.situacao) {
    throw new Error(resp.status === 429 ? "LIMITE" : (json?.code ?? `HTTP_${resp.status}`));
  }
  const bruto = json.data.reservadoAte;
  const ate = typeof bruto === "string" ? Date.parse(bruto) : NaN;
  return {
    situacao: json.data.situacao,
    reservadoAte: Number.isFinite(ate) ? new Date(ate).toISOString() : null,
  };
}

/**
 * Texto do prazo da reserva. Sem prazo conhecido (inclusive quando a leitura
 * falhou) não promete reserva nenhuma; com o prazo já vencido, diz que acabou.
 * `fuso` é o do aparelho de quem paga: é um prazo que corre agora, não a hora do atendimento.
 */
export function textoDaReserva(reservadoAte: string | null, agoraMs: number, fuso: string): string {
  const generico = "Conclua o pagamento para garantir o agendamento.";
  const ate = reservadoAte ? Date.parse(reservadoAte) : NaN;
  if (!Number.isFinite(ate)) return generico;
  // o prazo conhecido passou enquanto a tela estava aberta: não promete reserva
  if (ate <= agoraMs) {
    return "O prazo da reserva deste horário acabou e ele pode já ter sido ocupado. Se o pagamento não for aceito, escolha outro horário.";
  }
  const hora = new Date(ate).toLocaleTimeString("pt-BR", {
    hour: "2-digit",
    minute: "2-digit",
    timeZone: fuso,
  });
  const minutos = Math.max(1, Math.ceil((ate - agoraMs) / 60_000));
  const faltam = minutos === 1 ? "falta 1 minuto" : `faltam ${minutos} minutos`;
  return `Seu horário fica reservado até ${hora} (${faltam}). Conclua o pagamento até lá; depois disso ele volta a ficar livre para outras pessoas.`;
}
