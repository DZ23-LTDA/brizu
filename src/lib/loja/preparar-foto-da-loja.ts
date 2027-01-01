import { arquivoEmBase64 } from "@/lib/media/arquivo-em-base64";
import { prepareBrowserImage } from "@/lib/media/browser-image-upload";
import { MEDIA_BUCKET_UPLOAD_LIMIT_BYTES } from "@/lib/media/image-upload-boundary";

/** AVIF fica de fora do texto: só entra quando o navegador consegue convertê-lo. */
export const FOTO_NAO_ACEITA =
  "Não conseguimos usar esta foto. Escolha outra, em JPEG, PNG ou WebP, de até 10 MB.";

/** Logotipo, capa e galeria: reduz para até 200 KB, tira os metadados e devolve pronto para enviarFotoDaLoja. */
export async function prepararFotoDaLoja(arquivo: File) {
  const pronta = await prepareBrowserImage(arquivo, {
    allowedMimeTypes: ["image/jpeg", "image/png", "image/webp", "image/avif"],
    maxInputBytes: 10 * 1024 * 1024,
    maxBytes: MEDIA_BUCKET_UPLOAD_LIMIT_BYTES["shop-assets"],
    targetBytes: 200 * 1024,
    compressToWebp: true,
  });
  return { fotoBase64: await arquivoEmBase64(pronta.file), otimizada: pronta.compressed };
}
