/**
 * Foto e vídeo do cliente não vão ao provedor de IA: podem ter rosto, comprovante ou dado de saúde. A Sofia
 * lê só a legenda e sabe que algo foi mandado; quem vê é a equipe. Puro.
 */
const NOME = { image: "foto", video: "vídeo" } as const;
type Midia = (typeof NOME)[keyof typeof NOME];
type Mensagem = { direction: string; body: string | null; media_type: string | null };

/** O que o webhook grava no lugar da legenda que não veio (extractBody). */
const SEM_LEGENDA = /^\[(imagem|vídeo)\]$/i;

/** "foto" ou "vídeo", se foi isso que o cliente mandou. */
export function midiaDoCliente(m: Mensagem | undefined): Midia | null {
  if (m?.direction !== "inbound") return null;
  return m.media_type === "image" || m.media_type === "video" ? NOME[m.media_type] : null;
}

/** O que o cliente escreveu junto; vazio quando mandou só a foto ou o vídeo. */
export function legendaDe(m: Mensagem): string {
  const texto = (m.body ?? "").trim();
  return SEM_LEGENDA.test(texto) ? "" : texto;
}

/** A nota fica fora das marcas de dado: é nossa, não do cliente. */
export const notaDaMidia = (midia: Midia): string =>
  midia === "foto" ? "(mandou uma foto)" : "(mandou um vídeo)";

export const respostaDaMidia = (midia: Midia): string =>
  `Recebi ${midia === "foto" ? "sua foto" : "seu vídeo"}. Vou chamar alguém da equipe para ver.`;

/** Só entra quando há foto ou vídeo na conversa. */
export const REGRA_DA_MIDIA = `
- O cliente mandou foto ou vídeo nesta conversa. Você NÃO consegue ver: nunca descreva, adivinhe nem diga que viu. Responda ao que ele escreveu, normalmente. Só quando o pedido depender do que aparece na foto ou no vídeo, chame chamar_equipe_para_ver em vez de responder. É a exceção à regra de só encaminhar quando o cliente pede.`;
