import { ascii, juntar } from "./fotos-com-localizacao";

export const LUGAR = "-15.7942-047.8822/";
export const n32 = (...ns: number[]) =>
  juntar(...ns.map((n) => [n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255]));
export const caixa = (tipo: string, ...dados: ArrayLike<number>[]) => {
  const corpo = juntar(...dados);
  return juntar(n32(corpo.length + 8), ascii(tipo), corpo);
};

/** Trilha com duas amostras seguidas, num pedaço só, que começa em `posicao`. */
const trilha = (
  leitor: string,
  posicao: number,
  tamanhos: [number, number],
  ...aMais: Uint8Array[]
) =>
  caixa(
    "trak",
    caixa("tkhd", n32(0, 1)),
    caixa("tref", caixa("cdsc", n32(9))),
    caixa("udta", caixa("©xyz", ascii(LUGAR))),
    caixa(
      "mdia",
      caixa("mdhd", n32(0)),
      caixa("hdlr", n32(0, 0), ascii(leitor), n32(0, 0, 0), ascii("Celular Falso X1")),
      caixa(
        "minf",
        caixa(
          "stbl",
          caixa(
            "stsd",
            n32(0, 1),
            caixa(
              "avc1",
              new Uint8Array(42),
              ascii("Celular Falso X1".padEnd(32)),
              [0, 24, 255, 255],
            ),
          ),
          caixa("stsc", n32(0, 1, 1, 2, 1)),
          caixa("stsz", n32(0, 0, 2, ...tamanhos)),
          caixa("stco", n32(0, 1, posicao)),
          ...aMais,
        ),
      ),
    ),
  );

export const FTYP = caixa("ftyp", ascii("qt  "), n32(0));
export const IMAGEM = ascii("IMAGEM-IMAGEM");
const GPS = ascii(`GPS${LUGAR}`);
/** Vídeo de celular: a posição fica na caixa do filme, na da trilha, no XMP e numa trilha de telemetria. */
export const video = (
  dataLeitor = "meta",
  posicaoDaImagem = FTYP.length + 8,
  ...tabelasAMais: Uint8Array[]
) =>
  juntar(
    FTYP,
    caixa("mdat", IMAGEM, GPS),
    caixa(
      "moov",
      caixa("mvhd", n32(0)),
      trilha("vide", posicaoDaImagem, [6, IMAGEM.length - 6], ...tabelasAMais),
      trilha(dataLeitor, FTYP.length + 8 + IMAGEM.length, [3, GPS.length - 3]),
      caixa("meta", ascii(`com.apple.quicktime.location.ISO6709${LUGAR}`)),
      caixa("udta", ascii(`Celular Falso X1${LUGAR}`)),
    ),
    caixa("uuid", ascii(`xmp${LUGAR}`)),
    caixa("free", ascii(`sobra${LUGAR}`)),
  );
