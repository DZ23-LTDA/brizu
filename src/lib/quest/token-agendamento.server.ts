/**
 * B11.4 — prova de posse do agendamento público (cliente sem login).
 *
 * A rota de agendamento devolve este token; a rota de pagamento aceita SÓ ele e
 * monta o Solicitante (loja e cliente) a partir dele, nunca do corpo do pedido.
 * Formato: `v1.<dados em base64url>.<HMAC-SHA256 em base64url>`, dados =
 * { a: agendamento, s: loja, c: cliente, e: validade em segundos }.
 *
 * A chave é derivada do SUPABASE_SERVICE_ROLE_KEY (só existe no servidor) com um
 * rótulo próprio: o token não serve para nada além disto, e não há variável nova
 * para esquecer no deploy. Trocar a chave do Supabase invalida os tokens em voo
 * (validade curta: 2 h).
 */
import { lerAmbiente } from "@/lib/config/ambiente.server";
import {
  hmacSha256Base64Url,
  hmacSha256Bytes,
  iguaisEmTempoConstante,
} from "@/lib/seguranca/assinatura.server";

export const VALIDADE_DO_TOKEN_S = 2 * 60 * 60;
const VERSAO = "v1";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type PosseDoAgendamento = {
  agendamentoId: string;
  lojaId: string;
  clienteId: string;
  /** validade, em segundos desde a época */
  expiraEm: number;
};

function chave(): Buffer {
  const base = lerAmbiente("SUPABASE_SERVICE_ROLE_KEY")?.trim();
  if (!base) throw new Error("TOKEN_AGENDAMENTO_SEM_CHAVE");
  return hmacSha256Bytes(base, "brizu:token-agendamento:v1");
}

function assinar(dados: string): string {
  return hmacSha256Base64Url(chave(), `${VERSAO}.${dados}`);
}

export function emitirTokenDoAgendamento(
  posse: { agendamentoId: string; lojaId: string; clienteId: string },
  agoraMs = Date.now(),
): string {
  for (const id of [posse.agendamentoId, posse.lojaId, posse.clienteId]) {
    if (!UUID.test(id)) throw new Error("TOKEN_AGENDAMENTO_ID_INVALIDO");
  }
  const dados = Buffer.from(
    JSON.stringify({
      a: posse.agendamentoId,
      s: posse.lojaId,
      c: posse.clienteId,
      e: Math.floor(agoraMs / 1000) + VALIDADE_DO_TOKEN_S,
    }),
  ).toString("base64url");
  return `${VERSAO}.${dados}.${assinar(dados)}`;
}

/** Devolve a posse provada, ou null (adulterado, vencido, malformado). */
export function lerTokenDoAgendamento(
  token: unknown,
  agoraMs = Date.now(),
): PosseDoAgendamento | null {
  if (typeof token !== "string" || token.length > 1024) return null;
  const partes = token.split(".");
  if (partes.length !== 3 || partes[0] !== VERSAO) return null;
  const [, dados, assinatura] = partes;
  let esperada: Buffer;
  let recebida: Buffer;
  try {
    esperada = Buffer.from(assinar(dados), "base64url");
    recebida = Buffer.from(assinatura, "base64url");
  } catch {
    return null;
  }
  // comparação em tempo constante (a do app inteiro): não vaza a assinatura certa pelo tempo de
  // resposta; tamanho diferente ou vazio recusa sem lançar
  if (!iguaisEmTempoConstante(recebida, esperada)) return null;
  let obj: { a?: unknown; s?: unknown; c?: unknown; e?: unknown };
  try {
    obj = JSON.parse(Buffer.from(dados, "base64url").toString("utf8"));
  } catch {
    return null;
  }
  const { a, s, c, e } = obj;
  if (typeof a !== "string" || typeof s !== "string" || typeof c !== "string") return null;
  if (!UUID.test(a) || !UUID.test(s) || !UUID.test(c)) return null;
  if (typeof e !== "number" || !Number.isFinite(e) || e * 1000 <= agoraMs) return null;
  return { agendamentoId: a, lojaId: s, clienteId: c, expiraEm: e };
}
