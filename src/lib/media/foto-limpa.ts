import { bytesDoBase64 } from "@/lib/conta/foto-de-perfil";
import { logger } from "@/lib/infra/logger";
import { validateImageUploadBytes } from "@/lib/media/image-upload-boundary";
import { limparMetadados } from "@/lib/media/limpar-metadados";
import { resumoDoErro } from "@/lib/infra/resumo-do-erro";

/** Confere a foto que chegou ao servidor e corta localização e aparelho. O que não dá para limpar é recusado. */
export function fotoLimpa(
  base64: string,
  maxBytes: number,
): { foto: Uint8Array<ArrayBuffer>; mime: string } {
  try {
    const bytes = bytesDoBase64(base64) ?? new Uint8Array();
    const { mime } = validateImageUploadBytes(bytes, { maxBytes });
    return { foto: limparMetadados(bytes) as Uint8Array<ArrayBuffer>, mime };
  } catch (e) {
    logger.warn("[foto] envio recusado", { erro: resumoDoErro(e) });
    throw new Error("Não conseguimos usar esta foto. Escolha outra, em JPEG, PNG ou WebP.");
  }
}
