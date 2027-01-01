import { crc32, deflateSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { inspectImageBytes } from "@/lib/media/image-security";
import { FotoSemLimpezaError, limparMetadados } from "@/lib/media/limpar-metadados";
import {
  ADOBE,
  ascii,
  blocoPng,
  chunk,
  contem,
  ICC,
  jpeg,
  juntar,
  riff,
  SEGREDOS,
  segmento,
  SOF,
  tiff,
  VARREDURA,
  VP8L,
  vp8x,
  webp,
} from "../fixtures/fotos-com-localizacao";

const SEGREDO = ascii(SEGREDOS.join("|"));
const bloco = (tipo: string, dados: ArrayLike<number>) => blocoPng(tipo, dados, crc32);
const ASSINATURA = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const IHDR = bloco("IHDR", [0, 0, 0, 3, 0, 0, 0, 2, 8, 3, 0, 0, 0]);
const TRNS = bloco("tRNS", [0, 128]);
const IDAT = bloco("IDAT", deflateSync(Buffer.alloc(8)));
const IEND = bloco("IEND", []);
const png = (orientacao = 1) =>
  juntar(
    ASSINATURA,
    IHDR,
    bloco("PLTE", [0, 0, 0, 255, 255, 255]),
    TRNS,
    bloco("eXIf", tiff(orientacao)),
    bloco("tEXt", SEGREDO),
    bloco("iTXt", SEGREDO),
    bloco("tIME", [7, 234, 12, 26, 1, 2, 3]),
    IDAT,
    IEND,
    SEGREDO,
  );

const fotos = { JPEG: jpeg, PNG: png, WebP: webp };

describe("limparMetadados", () => {
  for (const [nome, foto] of Object.entries(fotos)) {
    it(`${nome}: sai sem localização, aparelho nem miniatura, e continua a mesma imagem`, () => {
      const original = foto(6);
      for (const s of SEGREDOS) expect(contem(original, s), `a foto de teste leva ${s}`).toBe(true);
      const limpa = limparMetadados(original);
      for (const s of SEGREDOS) expect(contem(limpa, s), s).toBe(false);
      expect(inspectImageBytes(limpa)).toEqual(inspectImageBytes(original));
      // limpar de novo não muda nada: o script das fotos antigas pode rodar outra vez
      expect(limparMetadados(limpa)).toEqual(limpa);
    });

    it(`${nome}: a orientação continua, sozinha; a normal não deixa EXIF nenhum`, () => {
      const deitada = limparMetadados(foto(6));
      const inicio = Buffer.from(deitada).indexOf(Buffer.from([0x49, 0x49, 0x2a, 0]));
      expect(inicio).toBeGreaterThan(0);
      // um campo só (0x0112), com o valor 6, e nenhum outro diretório
      expect([...deitada.subarray(inicio + 8, inicio + 26)]).toEqual([
        1, 0, 0x12, 1, 3, 0, 1, 0, 0, 0, 6, 0, 0, 0, 0, 0, 0, 0,
      ]);
      expect(contem(limparMetadados(foto(1)), "II*\0")).toBe(false);
      expect(contem(limparMetadados(foto(99)), "II*\0")).toBe(false);
    });

    it(`${nome}: cortado em qualquer ponto, é recusado e nunca vaza`, () => {
      const inteira = foto(6);
      const limpa = limparMetadados(inteira);
      for (let n = 0; n < inteira.length; n++) {
        let saida: Uint8Array;
        try {
          saida = limparMetadados(inteira.slice(0, n));
        } catch (e) {
          expect(e).toBeInstanceOf(FotoSemLimpezaError);
          continue;
        }
        // só passa quando o corte pegou o que vem depois do fim da imagem
        expect(saida).toEqual(limpa);
      }
    });
  }

  it("JPEG: ficam as cores e a varredura inteira, com FF 00 e reinício no meio", () => {
    const limpa = limparMetadados(jpeg());
    const jfif = segmento(0xe0, ascii("JFIF\0"), [1, 1, 1, 0, 72, 0, 72, 0, 0]);
    expect(limpa).toEqual(juntar([0xff, 0xd8], jfif, ICC, ADOBE, SOF, VARREDURA, [0xff, 0xd9]));
  });

  it("JPEG progressivo: metadado entre as varreduras também sai", () => {
    const foto = juntar(
      [0xff, 0xd8],
      SOF,
      VARREDURA,
      segmento(0xfe, SEGREDO),
      VARREDURA,
      [0xff, 0xd9],
    );
    expect(limparMetadados(foto)).toEqual(
      juntar([0xff, 0xd8], SOF, VARREDURA, VARREDURA, [0xff, 0xd9]),
    );
  });

  it("JPEG: preenchimento antes do reinício não termina a varredura", () => {
    const varredura = juntar(segmento(0xda, [1, 1, 0, 0, 63, 0]), [1, 0xff, 0xff, 0xd0, 3]);
    const foto = juntar([0xff, 0xd8], SOF, varredura, [0xff, 0xd9]);
    expect(limparMetadados(foto)).toEqual(foto);
  });

  it("GIF: a animação fica igual, sem comentário, XMP nem dado escondido na repetição", () => {
    const pedacos = (...dados: ArrayLike<number>[]) =>
      juntar(...dados.map((d) => juntar([d.length], d)), [0]);
    const programa = (nome: string, ...dados: ArrayLike<number>[]) =>
      juntar([0x21, 0xff], pedacos(ascii(nome), ...dados));
    const inicio = juntar(ascii("GIF89a"), [1, 0, 1, 0, 0x80, 0, 0], [0, 0, 0, 255, 255, 255]);
    const repete = programa("NETSCAPE2.0", [1, 0, 0]);
    const tempo = juntar([0x21, 0xf9], pedacos([0, 10, 0, 0]));
    const quadro = juntar([0x2c, 0, 0, 0, 0, 1, 0, 1, 0, 0, 2], pedacos([0x44, 1]));
    const comentario = juntar([0x21, 0xfe], pedacos(SEGREDO));
    const foto = juntar(
      inicio,
      repete,
      comentario,
      programa("XMP DataXMP", SEGREDO),
      programa("NETSCAPE2.0", [1, 0, 0], SEGREDO),
      juntar([0x21, 0xf9], pedacos([0, 10, 0, 0], SEGREDO)),
      tempo,
      quadro,
      tempo,
      quadro,
      [0x3b],
      SEGREDO,
    );
    const limpa = juntar(inicio, repete, tempo, quadro, tempo, quadro, [0x3b]);
    expect(limparMetadados(foto)).toEqual(limpa);
    for (const ruim of [foto.slice(0, inicio.length), limpa.slice(0, -4), juntar(inicio, [0x3b])])
      expect(() => limparMetadados(ruim)).toThrow(FotoSemLimpezaError);
  });

  it("PNG: a transparência fica, e o bloco da orientação tem CRC válido", () => {
    const limpa = limparMetadados(png(8));
    expect(contem(limpa, Buffer.from(TRNS).toString("latin1"))).toBe(true);
    const i = Buffer.from(limpa).indexOf("eXIf");
    const corpo = limpa.subarray(i, i + 4 + 26);
    expect(Buffer.from(limpa).readUInt32BE(i + 30)).toBe(crc32(corpo));
  });

  it("WebP: ficam cor e transparência; as marcas de EXIF e XMP saem do cabeçalho", () => {
    expect(limparMetadados(webp())).toEqual(riff(vp8x(0x30), chunk("ICCP", ascii("cores")), VP8L));
  });

  it("WebP animado: bloco estranho dentro do quadro sai", () => {
    const quadro = (...c: Uint8Array[]) => chunk("ANMF", juntar(new Uint8Array(16), ...c));
    const foto = riff(
      vp8x(0x02),
      chunk("ANIM", new Uint8Array(6)),
      quadro(VP8L, chunk("ZZZZ", SEGREDO)),
    );
    expect(limparMetadados(foto)).toEqual(
      riff(vp8x(0x02), chunk("ANIM", new Uint8Array(6)), quadro(VP8L)),
    );
  });

  it("o que não dá para limpar com certeza é recusado", () => {
    const avif = juntar([0, 0, 0, 20], ascii("ftypavif"), SEGREDO);
    const pngEstranho = juntar(ASSINATURA, IHDR, bloco("ZZZZ", SEGREDO), IDAT, IEND);
    const jpegEstranho = juntar(
      [0xff, 0xd8],
      segmento(0xf5, SEGREDO),
      SOF,
      VARREDURA,
      [0xff, 0xd9],
    );
    for (const foto of [avif, pngEstranho, jpegEstranho, ascii("GIF89a"), new Uint8Array()])
      expect(() => limparMetadados(foto)).toThrow(FotoSemLimpezaError);
  });
});
