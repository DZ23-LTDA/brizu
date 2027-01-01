import { VISUALIZACAO_UNICA } from "@/lib/atendimento/evolution-message-parse";
import type { Message } from "./types";

const COM_ARQUIVO = new Set(["image", "sticker", "video", "document"]);
/** O que o servidor grava quando não há legenda: com o arquivo na tela, sobra. */
const ROTULOS = new Set(["[imagem]", "[figurinha]", "[sticker]", "[vídeo]", "[documento]"]);

/** O que o balão mostra: o arquivo, o texto, ou o aviso. Balão vazio não existe. */
export function conteudoDaMensagem({ body, media_type }: Pick<Message, "body" | "media_type">): {
  arquivo: boolean;
  texto: string | null;
} {
  if (media_type && body === VISUALIZACAO_UNICA) {
    return { arquivo: false, texto: "Mensagem de visualização única. Veja no WhatsApp." };
  }
  const texto = body?.trim() ? body : null;
  if (media_type && COM_ARQUIVO.has(media_type)) {
    return { arquivo: true, texto: texto && ROTULOS.has(texto) ? null : texto };
  }
  if (texto) return { arquivo: false, texto };
  return {
    arquivo: false,
    texto:
      media_type === "audio"
        ? "[áudio]"
        : "Mensagem que não conseguimos mostrar. Veja no WhatsApp.",
  };
}
