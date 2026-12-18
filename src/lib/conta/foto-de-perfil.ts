/**
 * Foto de perfil do profissional (pública) e do cliente (privada).
 * Migração 20261124002010_brizu_foto_de_perfil.sql.
 *
 * O navegador reencoda a foto escolhida (JPEG, PNG ou WebP) para um WebP
 * quadrado de 512 px pelo canvas, o que já descarta o EXIF (localização do
 * celular). O servidor NÃO confia nisso: `validarWebpDaFoto` confere os bytes
 * de forma estrita antes de gravar (decisão D1 do orquestrador).
 */

/** Lado do quadrado gravado (px). */
export const LADO_DA_FOTO = 512;
/** Teto do arquivo que o servidor grava (os buckets seguem em 2 MB). */
export const MAX_BYTES_DA_FOTO = 100 * 1024;
/** O que o navegador procura ao reduzir a qualidade. */
export const ALVO_BYTES_DA_FOTO = 50 * 1024;
/** Qualidades tentadas, da melhor à mínima aceitável. */
const QUALIDADES_DA_FOTO = [0.85, 0.75, 0.65, 0.55];
/** O que a pessoa pode escolher na tela (o resultado é sempre WebP). */
export const TIPOS_DE_ENTRADA = ["image/jpeg", "image/png", "image/webp"] as const;
/** Teto do arquivo escolhido, antes do reencode (2 MB, regra do orquestrador). */
export const MAX_BYTES_DE_ENTRADA = 2 * 1024 * 1024;

export type TipoDeFoto = "profissional" | "cliente";

export const BUCKET_DA_FOTO: Record<TipoDeFoto, string> = {
  profissional: "fotos-profissionais",
  cliente: "fotos-clientes",
};

/**
 * Caminho no bucket (decisão c): <pasta>/<nome aleatório de 128 bits>.webp.
 * Pasta: id da conta (cliente, bucket privado: a política confere o dono por
 * ela) ou id da ficha em professionals (profissional, bucket público: a URL
 * não mostra o id da conta). Cada envio gera um nome novo.
 */
export const caminhoDaFoto = (pasta: string, nome: string) => `${pasta}/${nome}.webp`;

/** Nome aleatório de 128 bits (32 dígitos hexadecimais). */
export function novoNomeDaFoto(): string {
  const b = new Uint8Array(16);
  globalThis.crypto.getRandomValues(b);
  return Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
}

/** Só caminhos no formato exato <uuid>/<32 hex>.webp (o resto nunca vira URL). */
export const CAMINHO_OPACO =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\/[0-9a-f]{32}\.webp$/;

/**
 * Primeira qualidade que cabe no alvo; sem nenhuma, vale a da mínima se ainda
 * couber no teto. `null`: a foto tem detalhe demais para ser gravada.
 */
export async function comprimirAteOAlvo(
  codificar: (qualidade: number) => Promise<Uint8Array>,
): Promise<Uint8Array | null> {
  let ultima: Uint8Array | null = null;
  for (const qualidade of QUALIDADES_DA_FOTO) {
    ultima = await codificar(qualidade);
    if (ultima.length <= ALVO_BYTES_DA_FOTO) return ultima;
  }
  return ultima && ultima.length <= MAX_BYTES_DA_FOTO ? ultima : null;
}

export type ValidacaoDaFoto = { ok: true } | { ok: false; motivo: string };

const ascii = (b: Uint8Array, i: number) => String.fromCharCode(b[i], b[i + 1], b[i + 2], b[i + 3]);
const u32 = (b: Uint8Array, i: number) =>
  (b[i] | (b[i + 1] << 8) | (b[i + 2] << 16) | (b[i + 3] << 24)) >>> 0;
const u24 = (b: Uint8Array, i: number) => b[i] | (b[i + 1] << 8) | (b[i + 2] << 16);
const u16 = (b: Uint8Array, i: number) => b[i] | (b[i + 1] << 8);

// Flags do VP8X: ICC 0x20, alfa 0x10, EXIF 0x08, XMP 0x04, animação 0x02.
const VP8X_PROIBIDAS = 0x20 | 0x08 | 0x04 | 0x02;

/**
 * Validação estrita do WebP enviado: cabeçalho RIFF/WEBP real com o tamanho
 * declarado igual ao do arquivo; só os chunks VP8, VP8L, VP8X e ALPH, nesta
 * forma (VP8X primeiro, se houver; ALPH só com VP8X e antes de um VP8; uma
 * única imagem); nenhum EXIF, XMP, ICCP, animação ou chunk desconhecido, nem
 * pela flag do VP8X; dimensão exata de 512×512; no máximo 100 KB; nada depois do
 * último chunk.
 */
export function validarWebpDaFoto(bytes: Uint8Array): ValidacaoDaFoto {
  const falha = (motivo: string): ValidacaoDaFoto => ({ ok: false, motivo });
  if (bytes.length > MAX_BYTES_DA_FOTO) return falha("arquivo maior que 100 KB");
  if (bytes.length < 12 + 8) return falha("arquivo curto demais para ser WebP");
  if (ascii(bytes, 0) !== "RIFF" || ascii(bytes, 8) !== "WEBP") return falha("não é um WebP");
  if (u32(bytes, 4) !== bytes.length - 8) return falha("tamanho do RIFF não confere");

  let pos = 12;
  let primeiro = true;
  let temVp8x = false;
  let alfaPendente = false;
  let imagens = 0;
  let largura = 0;
  let altura = 0;
  let canvasLargura = 0;
  let canvasAltura = 0;
  while (pos < bytes.length) {
    if (pos + 8 > bytes.length) return falha("chunk truncado");
    const tipo = ascii(bytes, pos);
    const tamanho = u32(bytes, pos + 4);
    const dados = pos + 8;
    const fim = dados + tamanho + (tamanho % 2);
    if (fim > bytes.length) return falha(`chunk ${tipo.trim()} passa do fim do arquivo`);
    switch (tipo) {
      case "VP8X": {
        if (!primeiro || tamanho !== 10) return falha("VP8X fora do lugar ou com tamanho errado");
        const flags = bytes[dados];
        if (flags & VP8X_PROIBIDAS) return falha("WebP marca EXIF, XMP, ICC ou animação");
        temVp8x = true;
        canvasLargura = u24(bytes, dados + 4) + 1;
        canvasAltura = u24(bytes, dados + 7) + 1;
        break;
      }
      case "ALPH":
        if (!temVp8x || imagens > 0 || alfaPendente) return falha("ALPH fora do lugar");
        alfaPendente = true;
        break;
      case "VP8 ": {
        if (imagens > 0) return falha("mais de uma imagem no WebP");
        if (tamanho < 10) return falha("VP8 curto demais");
        if (bytes[dados + 3] !== 0x9d || bytes[dados + 4] !== 0x01 || bytes[dados + 5] !== 0x2a)
          return falha("VP8 sem o código de início");
        largura = u16(bytes, dados + 6) & 0x3fff;
        altura = u16(bytes, dados + 8) & 0x3fff;
        imagens++;
        alfaPendente = false;
        break;
      }
      case "VP8L": {
        if (imagens > 0 || alfaPendente) return falha("VP8L fora do lugar");
        if (tamanho < 5 || bytes[dados] !== 0x2f) return falha("VP8L sem assinatura");
        const bits = u32(bytes, dados + 1);
        largura = (bits & 0x3fff) + 1;
        altura = ((bits >>> 14) & 0x3fff) + 1;
        imagens++;
        break;
      }
      default:
        // EXIF, XMP, ICCP, ANIM, ANMF ou qualquer outro: recusado
        return falha(`chunk ${tipo.trim() || "?"} não é aceito (metadado ou desconhecido)`);
    }
    primeiro = false;
    pos = fim;
  }
  if (imagens !== 1) return falha("WebP sem imagem");
  if (alfaPendente) return falha("ALPH sem imagem");
  if (largura !== LADO_DA_FOTO || altura !== LADO_DA_FOTO)
    return falha(`a foto tem de ter ${LADO_DA_FOTO}×${LADO_DA_FOTO} px; veio ${largura}×${altura}`);
  if (temVp8x && (canvasLargura !== LADO_DA_FOTO || canvasAltura !== LADO_DA_FOTO))
    return falha("o VP8X declara outro tamanho");
  return { ok: true };
}

/**
 * Refaz o WebP só com a imagem: tira ICCP, EXIF, XMP e qualquer outro chunk.
 * O canvas do Chromium embute um perfil ICC (sRGB) no WebP; o servidor recusa
 * qualquer metadado, então o navegador limpa antes de enviar. Com alfa, sai
 * VP8X (só a flag de alfa) + ALPH + imagem; sem alfa, só a imagem (formato
 * simples). Devolve null se não houver exatamente uma imagem.
 */
export function webpSoComAImagem(bytes: Uint8Array): Uint8Array | null {
  if (bytes.length < 20 || ascii(bytes, 0) !== "RIFF" || ascii(bytes, 8) !== "WEBP") return null;
  const guardados: Uint8Array[] = [];
  let vp8x: Uint8Array | null = null;
  let alfa: Uint8Array | null = null;
  let imagem: Uint8Array | null = null;
  let pos = 12;
  while (pos + 8 <= bytes.length) {
    const tipo = ascii(bytes, pos);
    const tamanho = u32(bytes, pos + 4);
    const fim = pos + 8 + tamanho + (tamanho % 2);
    if (fim > bytes.length) return null;
    const pedaco = bytes.slice(pos, fim);
    if (tipo === "VP8X") vp8x = pedaco;
    else if (tipo === "ALPH") alfa = pedaco;
    else if (tipo === "VP8 " || tipo === "VP8L") {
      if (imagem) return null;
      imagem = pedaco;
    }
    pos = fim;
  }
  if (!imagem) return null;
  if (alfa && vp8x) {
    const x = vp8x.slice();
    x[8] = 0x10; // só a flag de alfa
    guardados.push(x, alfa);
  }
  guardados.push(imagem);
  const corpo = guardados.reduce((t, p) => t + p.length, 0);
  const out = new Uint8Array(12 + corpo);
  out.set([0x52, 0x49, 0x46, 0x46], 0); // RIFF
  const total = corpo + 4;
  out.set([total & 0xff, (total >> 8) & 0xff, (total >> 16) & 0xff, (total >>> 24) & 0xff], 4);
  out.set([0x57, 0x45, 0x42, 0x50], 8); // WEBP
  let i = 12;
  for (const p of guardados) {
    out.set(p, i);
    i += p.length;
  }
  return out;
}

/** Bytes de um base64 (sem prefixo data:), ou null se não for base64. */
export function bytesDoBase64(base64: string): Uint8Array | null {
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(base64) || base64.length % 4 !== 0) return null;
  const bin = atob(base64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/** Texto alternativo da foto de perfil. */
export const textoAlternativoDaFoto = (nome: string | null | undefined) =>
  nome?.trim() ? `Foto de ${nome.trim()}` : "Foto de perfil";
