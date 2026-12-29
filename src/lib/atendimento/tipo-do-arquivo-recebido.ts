import { logger } from "@/lib/infra/logger";
import { validateImageUploadBytes } from "@/lib/media/image-upload-boundary";
import { limparMetadados } from "@/lib/media/limpar-metadados";
import { limparVideo } from "@/lib/media/limpar-video";
import { resumoDoErro } from "@/lib/infra/resumo-do-erro";

export type ArquivoRecebido = {
  tipo: "foto" | "video" | "pdf";
  mimeType: string;
  bytes: Uint8Array;
};

/** O mesmo teto de pontos das outras fotos (image-security.ts), que não conhece GIF. */
const MAXIMO_DE_PONTOS_DO_GIF = 36_000_000;
/** Vale também para a foto que veio como documento, que tem teto maior. */
const TETO_DA_FOTO = 10 * 1024 * 1024;

const comeca = (b: Uint8Array, texto: string, em = 0) =>
  b.length >= em + texto.length && [...texto].every((c, i) => b[em + i] === c.charCodeAt(0));

/** OGG, AMR, MP3 e AAC: os formatos de voz que não são MP4. */
const audioSimples = (b: Uint8Array) =>
  comeca(b, "OggS") || comeca(b, "#!AMR") || (b[0] === 0xff && ((b[1] ?? 0) & 0xe0) === 0xe0);

/** A etiqueta ID3 do MP3 é texto livre, e pode esconder um MP4 atrás dela: sai antes de olhar o que é o arquivo. */
function semEtiquetaId3(original: Uint8Array): Uint8Array {
  let b = original;
  while (b.length >= 10 && comeca(b, "ID3")) {
    // o tamanho usa 7 bits por byte; o bit 0x10 das opções avisa que há um rodapé de 10 bytes
    const corpo = [6, 7, 8, 9].reduce((n, i) => n * 128 + (b[i]! & 0x7f), 0);
    b = b.subarray(10 + corpo + (b[5]! & 0x10 ? 10 : 0));
  }
  return b;
}

/**
 * O áudio em MP4 também guarda localização e aparelho. Tudo o que não se reconhece como os formatos acima passa pelo
 * limpador, porque o MP4 nem sempre começa pelo "ftyp". `null`: não dá para limpar com certeza, e não toca.
 */
export function limparAudioRecebido(original: Uint8Array): Uint8Array | null {
  const audio = semEtiquetaId3(original);
  if (audioSimples(audio)) return audio;
  try {
    return limparVideo(audio);
  } catch (e) {
    logger.warn("[midia-recebida] áudio recusado", {
      erro: resumoDoErro(e),
      bytes: original.length,
    });
    return null;
  }
}

/**
 * O que o cliente mandou, pelo conteúdo e nunca pelo que o remetente diz, já sem localização. `null`: não mostramos
 * (página, SVG, Word, foto HEIC, arquivo estragado ou que não dá para limpar com certeza).
 */
export function abrirArquivoRecebido(original: Uint8Array): ArquivoRecebido | null {
  try {
    if (comeca(original, "%PDF-")) {
      return { tipo: "pdf", mimeType: "application/pdf", bytes: original };
    }
    if (comeca(original, "GIF87a") || comeca(original, "GIF89a")) {
      if (original.length > TETO_DA_FOTO) throw new Error("GIF grande demais");
      const bytes = limparMetadados(original);
      const pontos = (bytes[6]! | (bytes[7]! << 8)) * (bytes[8]! | (bytes[9]! << 8));
      if (pontos > MAXIMO_DE_PONTOS_DO_GIF) throw new Error("GIF grande demais");
      return { tipo: "foto", mimeType: "image/gif", bytes };
    }
    if (comeca(original, "ftyp", 4)) {
      // HEIC e AVIF também começam assim: sem filme dentro, o limpador recusa
      return { tipo: "video", mimeType: "video/mp4", bytes: limparVideo(original) };
    }
    const { mime } = validateImageUploadBytes(original, {
      maxBytes: TETO_DA_FOTO,
      allowedMimeTypes: ["image/jpeg", "image/png", "image/webp"],
    });
    return { tipo: "foto", mimeType: mime, bytes: limparMetadados(original) };
  } catch (e) {
    logger.warn("[midia-recebida] arquivo recusado", {
      erro: resumoDoErro(e),
      bytes: original.length,
    });
    return null;
  }
}
