/**
 * Fotos sintéticas com localização e aparelho falsos dentro, montadas byte a byte: nenhuma foto de verdade no repositório.
 */
export const SEGREDOS = ["GPS-15.7942-47.8822", "Celular Falso X1", "MINIATURA-EMBUTIDA"];
const SEGREDO = SEGREDOS.join("|");

export const ascii = (s: string) => Uint8Array.from(s, (c) => c.charCodeAt(0));
export const juntar = (...partes: ArrayLike<number>[]) => {
  const saida = new Uint8Array(partes.reduce((total, p) => total + p.length, 0));
  let pos = 0;
  for (const p of partes) {
    saida.set(p, pos);
    pos += p.length;
  }
  return saida;
};
export const contem = (bytes: Uint8Array, trecho: string) =>
  Buffer.from(bytes).includes(Buffer.from(trecho, "latin1"));

const be32 = (n: number) => [n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];
const le32 = (n: number) => be32(n).reverse();

/** EXIF com fabricante, orientação e o ponteiro do GPS; os segredos vêm depois do diretório. */
export function tiff(orientacao: number, ordem: "II" | "MM" = "MM") {
  const n16 = (n: number) => (ordem === "MM" ? [n >> 8, n & 255] : [n & 255, n >> 8]);
  const n32 = ordem === "MM" ? be32 : le32;
  const campo = (tag: number, tipo: number, total: number, valor: number[]) => [
    ...n16(tag),
    ...n16(tipo),
    ...n32(total),
    ...valor,
  ];
  return juntar(
    ascii(ordem),
    n16(42),
    n32(8),
    n16(3),
    campo(0x010f, 2, SEGREDO.length, n32(50)),
    campo(0x0112, 3, 1, [...n16(orientacao), 0, 0]),
    campo(0x8825, 4, 1, n32(50)),
    n32(0),
    ascii(SEGREDO),
  );
}

export const segmento = (marca: number, ...dados: ArrayLike<number>[]) => {
  const corpo = juntar(...dados);
  return juntar([0xff, marca, (corpo.length + 2) >> 8, (corpo.length + 2) & 255], corpo);
};
export const SOF = segmento(0xc0, [8, 0, 2, 0, 3, 1, 1, 0x11, 0]);
/** Dados da imagem com FF 00 e um marcador de reinício no meio, que não terminam a varredura. */
export const VARREDURA = juntar(
  segmento(0xda, [1, 1, 0, 0, 63, 0]),
  [1, 0xff, 0, 2, 0xff, 0xd0, 3],
);
export const ICC = segmento(0xe2, ascii("ICC_PROFILE\0"), [1, 1], ascii("cores"));
export const ADOBE = segmento(0xee, ascii("Adobe"), [0, 100, 0, 0, 0, 0, 1]);

export const jpeg = (orientacao = 1) =>
  juntar(
    [0xff, 0xd8],
    segmento(0xe0, ascii("JFIF\0"), [1, 1, 1, 0, 72, 0, 72, 1, 1], ascii(SEGREDO)),
    segmento(0xe1, ascii("Exif\0\0"), tiff(orientacao)),
    segmento(0xe1, ascii("http://ns.adobe.com/xap/1.0/\0"), ascii(SEGREDO)),
    ICC,
    segmento(0xe2, ascii("MPF\0"), ascii(SEGREDO)),
    segmento(0xed, ascii(SEGREDO)),
    ADOBE,
    segmento(0xfe, ascii(SEGREDO)),
    SOF,
    VARREDURA,
    [0xff, 0xd9],
    ascii(SEGREDO),
  );

/** CRC conferido por fora (zlib): prova que o bloco que nós escrevemos é válido. */
export const blocoPng = (
  tipo: string,
  dados: ArrayLike<number>,
  crc: (b: Uint8Array) => number,
) => {
  const corpo = juntar(ascii(tipo), dados);
  return juntar(be32(dados.length), corpo, be32(crc(corpo)));
};

export const chunk = (tipo: string, dados: ArrayLike<number>) =>
  juntar(ascii(tipo), le32(dados.length), dados, dados.length % 2 ? [0] : []);
export const riff = (...chunks: Uint8Array[]) => {
  const corpo = juntar(ascii("WEBP"), ...chunks);
  return juntar(ascii("RIFF"), le32(corpo.length), corpo);
};
/** 3 x 2 px, sem perda. */
export const VP8L = chunk("VP8L", [0x2f, 2, 0x40, 0, 0]);
export const vp8x = (flags: number) => chunk("VP8X", [flags, 0, 0, 0, 2, 0, 0, 1, 0, 0]);

export const webp = (orientacao = 1) =>
  riff(
    vp8x(0x20 | 0x10 | 0x08 | 0x04),
    chunk("ICCP", ascii("cores")),
    VP8L,
    chunk("EXIF", tiff(orientacao, "II")),
    chunk("XMP ", ascii(SEGREDO)),
    chunk("ZZZZ", ascii(SEGREDO)),
  );
