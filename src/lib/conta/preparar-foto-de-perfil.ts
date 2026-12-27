import {
  LADO_DA_FOTO,
  MAX_BYTES_DE_ENTRADA,
  TIPOS_DE_ENTRADA,
  comprimirAteOAlvo,
  webpSoComAImagem,
} from "@/lib/conta/foto-de-perfil";

/** Quadrado central de 512 px em WebP, só com a imagem (sem metadado). */
async function quadradoEmWebp(arquivo: File): Promise<Uint8Array> {
  if (!(TIPOS_DE_ENTRADA as readonly string[]).includes(arquivo.type))
    throw new Error("Escolha uma foto JPEG, PNG ou WebP.");
  if (arquivo.size > MAX_BYTES_DE_ENTRADA) throw new Error("A foto passa de 2 MB.");
  const bitmap = await createImageBitmap(arquivo);
  try {
    const lado = Math.min(bitmap.width, bitmap.height);
    const canvas = document.createElement("canvas");
    canvas.width = LADO_DA_FOTO;
    canvas.height = LADO_DA_FOTO;
    const ctx = canvas.getContext("2d", { alpha: false });
    if (!ctx) throw new Error("Seu navegador não conseguiu preparar a foto.");
    ctx.drawImage(
      bitmap,
      (bitmap.width - lado) / 2,
      (bitmap.height - lado) / 2,
      lado,
      lado,
      0,
      0,
      LADO_DA_FOTO,
      LADO_DA_FOTO,
    );
    const foto = await comprimirAteOAlvo(async (qualidade) => {
      const blob = await new Promise<Blob | null>((r) => canvas.toBlob(r, "image/webp", qualidade));
      if (!blob || blob.type !== "image/webp")
        throw new Error("Seu navegador não gera WebP. Tente outro navegador.");
      const limpo = webpSoComAImagem(new Uint8Array(await blob.arrayBuffer()));
      if (!limpo) throw new Error("Não conseguimos preparar a foto.");
      return limpo;
    });
    if (!foto) throw new Error("Essa foto tem detalhes demais; tente outra.");
    return foto;
  } finally {
    bitmap.close();
  }
}

function base64(bytes: Uint8Array) {
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000)
    s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

/** A foto escolhida, pronta para enviar: quadrada, sem metadado, em base64. */
export const prepararFotoDePerfil = async (arquivo: File) => base64(await quadradoEmWebp(arquivo));
