/**
 * Helpers puros de parsing do payload Evolution API.
 * Extraído do route handler para permitir testes unitários sem subir o webhook inteiro.
 *
 * Não importa nada do Supabase / runtime — pode ser usado em qualquer ambiente.
 */

export type MessageKey = {
  id?: string;
  remoteJid?: string;
  remoteJidAlt?: string;
  fromMe?: boolean;
};

type Embrulho = { message?: EvolutionMessageContent };

export type EvolutionMessageContent = {
  conversation?: string;
  extendedTextMessage?: { text?: string };
  imageMessage?: { caption?: string; url?: string };
  videoMessage?: { caption?: string; url?: string };
  audioMessage?: { url?: string };
  /** o vídeo redondo */
  ptvMessage?: { url?: string };
  documentMessage?: { fileName?: string; caption?: string; url?: string };
  stickerMessage?: { url?: string };
  // o conteúdo vem um nível abaixo (nomes do protocolo do WhatsApp; conferir com mensagem real)
  ephemeralMessage?: Embrulho;
  documentWithCaptionMessage?: Embrulho;
  viewOnceMessage?: Embrulho;
  viewOnceMessageV2?: Embrulho;
  viewOnceMessageV2Extension?: Embrulho;
};

/** O cliente pediu que fosse vista uma vez: a conversa diz que chegou, mas não reabre o arquivo. */
export const VISUALIZACAO_UNICA = "[visualização única]";

/**
 * Telefone de um JID. Grupo, broadcast e `@lid` não têm telefone: o LID é um
 * identificador anônimo do WhatsApp, e gravar os dígitos dele como telefone
 * criava conversa com número inexistente. Para `@lid`, use `extractPhone`,
 * que lê o `remoteJidAlt`.
 */
export function extractPhoneFromJid(remoteJid: string | null | undefined): string | null {
  if (!remoteJid) return null;
  if (remoteJid.includes("@g.us") || remoteJid.includes("broadcast") || remoteJid.includes("@lid"))
    return null;
  return remoteJid.split("@")[0]?.replace(/\D/g, "") || null;
}

export function extractPhone(key: MessageKey | undefined): string | null {
  if (!key) return null;
  const jid = key.remoteJid ?? "";
  // Grupo e broadcast não são conversa individual, nem com alternativo.
  if (jid.includes("@g.us") || jid.includes("broadcast")) return null;
  // O alternativo só vale para `@lid` (identificador anônimo, sem telefone).
  if (jid.includes("@lid")) return extractPhoneFromJid(key.remoteJidAlt);
  // Sem remoteJid não há outra identidade em conflito: vale o alternativo.
  if (!key.remoteJid) return extractPhoneFromJid(key.remoteJidAlt);
  // remoteJid presente: só ele identifica a conversa (não resolvido = null).
  return extractPhoneFromJid(key.remoteJid);
}

/**
 * Telefone de um contato da Evolution (findContacts). O contato `@lid` pode
 * trazer o telefone em `remoteJidAlt` (como as mensagens) ou em `id`; grupo e
 * broadcast nunca viram conversa. Mesma regra para contato e mensagem: sem
 * isso a conversa não era criada e as mensagens dela eram descartadas na
 * sincronização retroativa.
 */
export function telefoneDoContato(c: {
  id?: string;
  remoteJid?: string;
  remoteJidAlt?: string;
}): string | null {
  // Mesma precedência de extractPhone: o remoteJid presente manda.
  const jid = c.remoteJid ?? "";
  const grupo = (v?: string) => !!v && (v.includes("@g.us") || v.includes("broadcast"));
  if (grupo(c.remoteJid) || grupo(c.id)) return null;
  if (jid.includes("@lid")) {
    // id só serve como JID completo: só dígitos aqui pode ser o próprio LID
    return (
      extractPhoneFromJid(c.remoteJidAlt) ??
      (c.id?.endsWith("@s.whatsapp.net") ? extractPhoneFromJid(c.id) : null)
    );
  }
  // sem remoteJid: alternativo, senão o id (formato antigo, inclusive só dígitos)
  if (!c.remoteJid) return extractPhoneFromJid(c.remoteJidAlt) ?? extractPhoneFromJid(c.id);
  // remoteJid presente e não resolvido: null (nunca um alternativo em conflito)
  return extractPhoneFromJid(c.remoteJid);
}

export function extractBody(
  msg: EvolutionMessageContent | undefined,
  nivel = 0,
): {
  body: string | null;
  media_type: string | null;
  media_url: string | null;
} {
  // o conteúdo vem de fora: embrulho dentro de embrulho tem limite
  if (!msg || nivel > 4) return { body: null, media_type: null, media_url: null };
  const dentro = msg.ephemeralMessage?.message ?? msg.documentWithCaptionMessage?.message;
  if (dentro) return extractBody(dentro, nivel + 1);
  const umaVez =
    msg.viewOnceMessage?.message ??
    msg.viewOnceMessageV2?.message ??
    msg.viewOnceMessageV2Extension?.message;
  if (umaVez) {
    const { media_type } = extractBody(umaVez, nivel + 1);
    // áudio seria transcrito: como documento, vai direto para a equipe
    const tipo = media_type === "audio" ? "document" : media_type;
    return { body: tipo && VISUALIZACAO_UNICA, media_type: tipo, media_url: null };
  }
  if (msg.conversation) return { body: msg.conversation, media_type: null, media_url: null };
  if (msg.extendedTextMessage?.text)
    return { body: msg.extendedTextMessage.text, media_type: null, media_url: null };
  if (msg.imageMessage)
    return {
      body: msg.imageMessage.caption ?? "[imagem]",
      media_type: "image",
      media_url: msg.imageMessage.url ?? null,
    };
  if (msg.videoMessage)
    return {
      body: msg.videoMessage.caption ?? "[vídeo]",
      media_type: "video",
      media_url: msg.videoMessage.url ?? null,
    };
  if (msg.ptvMessage)
    return { body: "[vídeo]", media_type: "video", media_url: msg.ptvMessage.url ?? null };
  if (msg.audioMessage)
    return { body: "[áudio]", media_type: "audio", media_url: msg.audioMessage.url ?? null };
  if (msg.documentMessage) {
    const { fileName = "[documento]", caption, url } = msg.documentMessage;
    return {
      body: caption && caption !== fileName ? `${fileName}\n${caption}` : fileName,
      media_type: "document",
      media_url: url ?? null,
    };
  }
  if (msg.stickerMessage)
    return {
      body: "[figurinha]",
      media_type: "sticker",
      media_url: msg.stickerMessage.url ?? null,
    };
  return { body: null, media_type: null, media_url: null };
}

export function normalizeTextForIntent(text: string | null | undefined): string {
  return (text ?? "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .trim();
}

export function countWebhookMessages(payload: unknown): number {
  if (Array.isArray(payload)) return payload.length;
  if (payload && typeof payload === "object" && "messages" in payload) {
    const messages = (payload as { messages?: unknown }).messages;
    return Array.isArray(messages) ? messages.length : 0;
  }
  return payload && typeof payload === "object" && "key" in payload ? 1 : 0;
}
