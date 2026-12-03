/**
 * Envio de WhatsApp pela ferramenta `send_whatsapp_message` da Sofia.
 *
 * 1. Aprovação do lado do servidor. A ferramenta é chamada pelo modelo, então
 *    `confirmed=true` sozinho não prova nada. A prévia (`confirmed=false`)
 *    devolve um token assinado (HMAC) que amarra loja, usuário, conversa, a
 *    mensagem do usuário que originou a prévia e o conteúdo exato (destino +
 *    texto). Para enviar, o token tem de bater com o que vai sair, estar no
 *    prazo, e a ÚLTIMA mensagem do usuário tem de ser a primeira depois da
 *    prévia e uma confirmação explícita ("sim", "pode enviar", ...), sem
 *    negação. Texto ou destino alterados, token de outra conversa, prévia sem
 *    resposta do usuário, ou resposta que não confirma: não envia.
 *
 * 2. Envio único. A chave (`externalId`) da trava durável do hub deriva da
 *    mensagem de confirmação, da mensagem da prévia e do conteúdo: nada
 *    aleatório nem de horário, tamanho fixo. O mesmo turno repetido (rede,
 *    regerar, a IA chamando a ferramenta duas vezes) dá a mesma chave e não sai
 *    de novo; outro conteúdo ou outra confirmação, outra chave. Sem os ids das
 *    mensagens não há chave e não há envio.
 *
 * A chave do HMAC é derivada do SUPABASE_SERVICE_ROLE_KEY (só existe no
 * servidor) com um rótulo próprio, como em `token-agendamento.server.ts`.
 */
import { createHash, createHmac, timingSafeEqual } from "node:crypto";

export const VALIDADE_DA_APROVACAO_S = 30 * 60;
const VERSAO = "v1";

type Conteudo = { to: string; text: string };
type Contexto = { shopId: string; userId: string; threadId?: string | null };
type MensagemUi = { id?: string; role: string; parts?: unknown };

function chaveHmac(): Buffer {
  const base = process.env["SUPABASE_SERVICE_ROLE_KEY"]?.trim();
  if (!base) throw new Error("SOFIA_APROVACAO_SEM_CHAVE");
  return createHmac("sha256", base).update("brizu:sofia-aprovacao-whatsapp:v1").digest();
}

function assinar(dados: string): string {
  return createHmac("sha256", chaveHmac()).update(`${VERSAO}.${dados}`).digest("base64url");
}

function resumoConteudo(c: Conteudo): string {
  const destino = c.to.replace(/\D/g, "");
  return createHash("sha256").update(`${destino}\n${c.text}`, "utf8").digest("hex");
}

function ultimaDoUsuario(mensagens: MensagemUi[]): MensagemUi | undefined {
  return [...mensagens].reverse().find((m) => m.role === "user");
}

function textoDe(m: MensagemUi): string {
  if (!Array.isArray(m.parts)) return "";
  return m.parts
    .map((p) =>
      p && typeof p === "object" && (p as { type?: unknown }).type === "text"
        ? String((p as { text?: unknown }).text ?? "")
        : "",
    )
    .join(" ");
}

// Confirmação = a mensagem INTEIRA só com palavras de aprovação (lista
// fechada): "sim", "pode enviar", "ok, manda", "confirmo". Pergunta ("quem
// mandou isso?"), negação ou qualquer outra palavra ("envia amanhã") não
// confirma: na dúvida, não envia.
const APROVA = new Set([
  "sim",
  "s",
  "ss",
  "pode",
  "ok",
  "okay",
  "okey",
  "confirmo",
  "confirma",
  "confirmado",
  "confirmada",
  "envia",
  "envie",
  "enviar",
  "enviado",
  "manda",
  "mande",
  "mandar",
  "dispara",
  "isso",
  "claro",
  "beleza",
  "blz",
  "certo",
  "perfeito",
  "aprovado",
  "aprovada",
  "aprovo",
  "autorizo",
  "positivo",
  "👍",
  "✅",
]);
const NEUTRA = new Set([
  "por",
  "favor",
  "pf",
  "pfv",
  "pfvr",
  "obrigado",
  "obrigada",
  "valeu",
  "vlw",
  "mesmo",
  "sim",
  "pode",
  "ja",
  "agora",
  "entao",
  "e",
  "a",
  "o",
  "essa",
  "esta",
  "ela",
  "ele",
  "mensagem",
  "msg",
  "la",
  "vai",
  "fechado",
  "show",
  "top",
]);

/** "sim", "pode enviar", "ok, manda" -> true; "não", "quem mandou isso?", "envia amanhã" -> false. */
export function ehConfirmacaoExplicita(texto: string): boolean {
  const t = texto
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .trim();
  if (!t || t.length > 120 || t.includes("?")) return false;
  const palavras = t
    .replace(/[-.,!;:()"']+/g, " ")
    .split(/\s+/)
    .filter(Boolean);
  if (palavras.length === 0 || palavras.length > 8) return false;
  if (!palavras.every((w) => APROVA.has(w) || NEUTRA.has(w))) return false;
  return palavras.some((w) => APROVA.has(w));
}

/** Token da prévia; `mensagens` = histórico do turno em que a prévia foi feita. */
export function emitirAprovacaoEnvio(
  ctx: Contexto,
  conteudo: Conteudo,
  mensagens: MensagemUi[],
  agoraMs = Date.now(),
): string | null {
  const previa = ultimaDoUsuario(mensagens)?.id?.trim();
  if (!previa) return null;
  const dados = Buffer.from(
    JSON.stringify({
      s: ctx.shopId,
      u: ctx.userId,
      t: ctx.threadId ?? "",
      m: previa,
      h: resumoConteudo(conteudo),
      e: Math.floor(agoraMs / 1000) + VALIDADE_DA_APROVACAO_S,
    }),
  ).toString("base64url");
  return `${VERSAO}.${dados}.${assinar(dados)}`;
}

export type ResultadoAprovacao = { ok: true; externalId: string } | { ok: false; motivo: string };

/** Confere a aprovação e devolve a chave de envio único. */
export function conferirAprovacaoEnvio(
  token: unknown,
  ctx: Contexto,
  conteudo: Conteudo,
  mensagens: MensagemUi[],
  agoraMs = Date.now(),
): ResultadoAprovacao {
  if (typeof token !== "string") return { ok: false, motivo: "sem_aprovacao" };
  const partes = token.split(".");
  if (partes.length !== 3 || partes[0] !== VERSAO)
    return { ok: false, motivo: "aprovacao_invalida" };
  const [, dados, assinatura] = partes;
  const esperada = Buffer.from(assinar(dados));
  const recebida = Buffer.from(assinatura);
  if (esperada.length !== recebida.length || !timingSafeEqual(esperada, recebida)) {
    return { ok: false, motivo: "aprovacao_invalida" };
  }
  let a: { s?: unknown; u?: unknown; t?: unknown; m?: unknown; h?: unknown; e?: unknown };
  try {
    a = JSON.parse(Buffer.from(dados, "base64url").toString("utf8"));
  } catch {
    return { ok: false, motivo: "aprovacao_invalida" };
  }
  if (typeof a.e !== "number" || a.e < Math.floor(agoraMs / 1000)) {
    return { ok: false, motivo: "aprovacao_vencida" };
  }
  if (a.s !== ctx.shopId || a.u !== ctx.userId || a.t !== (ctx.threadId ?? "")) {
    return { ok: false, motivo: "aprovacao_de_outra_conversa" };
  }
  if (a.h !== resumoConteudo(conteudo))
    return { ok: false, motivo: "conteudo_diferente_da_previa" };
  if (typeof a.m !== "string" || !a.m) return { ok: false, motivo: "aprovacao_invalida" };

  // a confirmação: a primeira mensagem do usuário depois da prévia, e é a última
  const doUsuario = mensagens.filter((m) => m.role === "user");
  const i = doUsuario.findIndex((m) => m.id === a.m);
  const confirmacao = doUsuario[doUsuario.length - 1];
  if (i < 0 || i !== doUsuario.length - 2 || !confirmacao?.id?.trim()) {
    return { ok: false, motivo: "sem_resposta_do_usuario_a_previa" };
  }
  if (!ehConfirmacaoExplicita(textoDe(confirmacao))) {
    return { ok: false, motivo: "usuario_nao_confirmou" };
  }
  const externalId = `sofia-reply:${createHash("sha256")
    .update(`${confirmacao.id.trim()}\n${a.m}\n${a.h}`, "utf8")
    .digest("hex")}`;
  return { ok: true, externalId };
}
