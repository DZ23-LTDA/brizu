/**
 * Tira da foto tudo que não é a imagem: localização, aparelho, data, programa e miniatura embutida. Corta os
 * blocos de metadados sem recodificar, então a qualidade não muda. Vale no navegador, no servidor e no script das
 * fotos antigas (scripts/cutover/limpar-fotos-antigas.mjs, que o Node lê direto: só sintaxe que some ao tirar os tipos).
 *
 * Ficam só os blocos conhecidos que mudam o que se vê (cor, transparência, animação). A orientação volta num bloco
 * mínimo, sem mais nada. O que não dá para limpar com certeza é recusado, inclusive AVIF.
 */
export class FotoSemLimpezaError extends Error {
  constructor(motivo: string) {
    super(`foto_sem_limpeza: ${motivo}`);
    this.name = "FotoSemLimpezaError";
  }
}

const recusar = (motivo: string): never => {
  throw new FotoSemLimpezaError(motivo);
};

const texto = (b: Uint8Array, i: number, n: number) => String.fromCharCode(...b.subarray(i, i + n));
const visao = (b: Uint8Array) => new DataView(b.buffer, b.byteOffset, b.byteLength);

function juntar(partes: readonly Uint8Array[]): Uint8Array<ArrayBuffer> {
  const saida = new Uint8Array(partes.reduce((total, p) => total + p.length, 0));
  let pos = 0;
  for (const p of partes) {
    saida.set(p, pos);
    pos += p.length;
  }
  return saida;
}

/** A orientação (2 a 8) escrita no EXIF; 1 quando não há, é a normal ou não dá para ler. */
function orientacaoDoTiff(b: Uint8Array): number {
  const ordem = texto(b, 0, 2);
  if (b.length < 14 || (ordem !== "II" && ordem !== "MM")) return 1;
  const le = ordem === "II";
  const v = visao(b);
  const ifd = v.getUint32(4, le);
  if (ifd + 2 > b.length) return 1;
  const total = v.getUint16(ifd, le);
  for (let i = 0; i < total; i++) {
    const campo = ifd + 2 + i * 12;
    if (campo + 12 > b.length) return 1;
    if (v.getUint16(campo, le) !== 0x0112) continue;
    const valor = v.getUint16(campo + 8, le);
    return valor >= 2 && valor <= 8 ? valor : 1;
  }
  return 1;
}

/** EXIF só com a orientação. */
const tiffDaOrientacao = (valor: number) =>
  // prettier-ignore
  Uint8Array.of(0x49, 0x49, 0x2a, 0, 8, 0, 0, 0, 1, 0, 0x12, 0x01, 3, 0, 1, 0, 0, 0, valor, 0, 0, 0, 0, 0, 0, 0);

const EXIF = Uint8Array.of(0x45, 0x78, 0x69, 0x66, 0, 0);
const semPrefixoExif = (b: Uint8Array) => (texto(b, 0, 6) === "Exif\0\0" ? b.subarray(6) : b);

function limparJpeg(b: Uint8Array): Uint8Array<ArrayBuffer> {
  const inicio: Uint8Array[] = [b.subarray(0, 2)];
  const resto: Uint8Array[] = [];
  let orientacao = 1;
  let temImagem = false;
  let pos = 2;
  for (;;) {
    if (b[pos] !== 0xff) recusar("JPEG fora do formato");
    while (b[pos] === 0xff) pos++;
    const marca = b[pos++];
    if (marca === undefined) recusar("JPEG cortado");
    // fim da imagem: o que vier depois (outra foto, vídeo da foto em movimento) não entra
    if (marca === 0xd9) break;
    const tamanho = pos + 2 <= b.length ? (b[pos]! << 8) | b[pos + 1]! : 0;
    if (tamanho < 2 || pos + tamanho > b.length) recusar("JPEG cortado");
    const dados = b.subarray(pos + 2, pos + tamanho);
    const bloco = juntar([Uint8Array.of(0xff, marca!), b.subarray(pos, pos + tamanho)]);
    pos += tamanho;
    if (marca === 0xe0) {
      // JFIF: fica a densidade, sai a miniatura
      if (texto(dados, 0, 5) === "JFIF\0" && dados.length >= 12 && inicio.length === 1)
        inicio.push(Uint8Array.of(0xff, 0xe0, 0, 16, ...dados.subarray(0, 12), 0, 0));
    } else if (marca === 0xe1) {
      if (texto(dados, 0, 6) === "Exif\0\0" && orientacao === 1)
        orientacao = orientacaoDoTiff(dados.subarray(6));
    } else if (marca === 0xe2) {
      if (texto(dados, 0, 12) === "ICC_PROFILE\0") resto.push(bloco);
    } else if (marca === 0xee) {
      // sem o bloco da Adobe, as cores de alguns arquivos saem trocadas
      if (texto(dados, 0, 5) === "Adobe") resto.push(bloco);
    } else if (marca! >= 0xc0 && marca! <= 0xdf && !(marca! >= 0xd0 && marca! <= 0xd8)) {
      resto.push(bloco);
      if (marca === 0xda) {
        const comeco = pos;
        // acaba no primeiro marcador que não é dado (FF 00), preenchimento (FF FF) nem reinício (FF D0 a D7)
        const continua = (x: number | undefined) =>
          x === 0 || x === 0xff || (x! >= 0xd0 && x! <= 0xd7);
        while (pos < b.length && !(b[pos] === 0xff && !continua(b[pos + 1]))) pos++;
        resto.push(b.subarray(comeco, pos));
        temImagem = true;
      }
    } else if (!((marca! >= 0xe3 && marca! <= 0xef) || marca === 0xfe)) {
      recusar("JPEG com bloco desconhecido");
    }
  }
  if (!temImagem) recusar("JPEG sem imagem");
  if (orientacao !== 1) {
    const tiff = tiffDaOrientacao(orientacao);
    inicio.push(Uint8Array.of(0xff, 0xe1, 0, 2 + EXIF.length + tiff.length), EXIF, tiff);
  }
  return juntar([...inicio, ...resto, Uint8Array.of(0xff, 0xd9)]);
}

const PNG = "\x89PNG\r\n\x1a\n";
const BLOCOS_DO_PNG = new Set(
  "IHDR PLTE IDAT IEND tRNS gAMA cHRM sRGB iCCP sBIT bKGD pHYs cICP mDCV cLLI acTL fcTL fdAT".split(
    " ",
  ),
);

function crc32(b: Uint8Array): number {
  let crc = ~0;
  for (const byte of b) {
    crc ^= byte;
    for (let i = 0; i < 8; i++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
  }
  return ~crc >>> 0;
}

function blocoPng(tipo: string, dados: Uint8Array): Uint8Array {
  const corpo = juntar([Uint8Array.from(tipo, (c) => c.charCodeAt(0)), dados]);
  const bloco = new Uint8Array(corpo.length + 8);
  visao(bloco).setUint32(0, dados.length);
  bloco.set(corpo, 4);
  visao(bloco).setUint32(corpo.length + 4, crc32(corpo));
  return bloco;
}

function limparPng(b: Uint8Array): Uint8Array<ArrayBuffer> {
  const blocos: Uint8Array[] = [];
  let orientacao = 1;
  let temImagem = false;
  let pos = 8;
  for (;;) {
    if (pos + 12 > b.length) recusar("PNG cortado");
    const tamanho = visao(b).getUint32(pos);
    const tipo = texto(b, pos + 4, 4);
    const fim = pos + 12 + tamanho;
    if (fim > b.length) recusar("PNG cortado");
    if ((blocos.length === 0) !== (tipo === "IHDR")) recusar("PNG fora do formato");
    if (BLOCOS_DO_PNG.has(tipo)) blocos.push(b.subarray(pos, fim));
    // letra maiúscula no início: bloco sem o qual a imagem não abre
    else if (!/^[a-z]/.test(tipo)) recusar("PNG com bloco desconhecido");
    else if (tipo === "eXIf") orientacao = orientacaoDoTiff(b.subarray(pos + 8, fim - 4));
    if (tipo === "IDAT") temImagem = true;
    pos = fim;
    if (tipo === "IEND") break;
  }
  if (!temImagem) recusar("PNG sem imagem");
  if (orientacao !== 1) blocos.splice(1, 0, blocoPng("eXIf", tiffDaOrientacao(orientacao)));
  return juntar([b.subarray(0, 8), ...blocos]);
}

const WEBP_EXIF = 0x08;
const WEBP_XMP = 0x04;
const IMAGEM_WEBP = new Set(["ALPH", "VP8 ", "VP8L"]);

function blocoWebp(tipo: string, dados: Uint8Array): Uint8Array {
  const bloco = new Uint8Array(8 + dados.length + (dados.length % 2));
  bloco.set(Uint8Array.from(tipo, (c) => c.charCodeAt(0)));
  visao(bloco).setUint32(4, dados.length, true);
  bloco.set(dados, 8);
  return bloco;
}

function* blocosWebp(b: Uint8Array): Generator<[tipo: string, dados: Uint8Array]> {
  let pos = 0;
  while (pos < b.length) {
    if (pos + 8 > b.length) recusar("WebP cortado");
    const tamanho = visao(b).getUint32(pos + 4, true);
    if (pos + 8 + tamanho > b.length) recusar("WebP cortado");
    yield [texto(b, pos, 4), b.subarray(pos + 8, pos + 8 + tamanho)];
    pos += 8 + tamanho + (tamanho % 2);
  }
}

function limparWebp(b: Uint8Array): Uint8Array<ArrayBuffer> {
  const fim = 8 + visao(b).getUint32(4, true);
  if (fim > b.length) recusar("WebP cortado");
  const blocos: Uint8Array[] = [];
  let cabecalho: Uint8Array | null = null;
  let orientacao = 1;
  let temImagem = false;
  for (const [tipo, dados] of blocosWebp(b.subarray(12, fim))) {
    if (tipo === "VP8X") {
      if (cabecalho || blocos.length > 0 || dados.length !== 10) recusar("WebP fora do formato");
      cabecalho = dados.slice();
    } else if (tipo === "ICCP" || tipo === "ANIM") {
      blocos.push(blocoWebp(tipo, dados));
    } else if (tipo === "ANMF") {
      if (dados.length < 16) recusar("WebP cortado");
      const quadro = [...blocosWebp(dados.subarray(16))].filter(([t]) => IMAGEM_WEBP.has(t));
      blocos.push(
        blocoWebp(
          tipo,
          juntar([dados.subarray(0, 16), ...quadro.map(([t, d]) => blocoWebp(t, d))]),
        ),
      );
      temImagem = true;
    } else if (IMAGEM_WEBP.has(tipo)) {
      blocos.push(blocoWebp(tipo, dados));
      temImagem = temImagem || tipo !== "ALPH";
    } else if (tipo === "EXIF") {
      orientacao = orientacaoDoTiff(semPrefixoExif(dados));
    }
  }
  if (!temImagem) recusar("WebP sem imagem");
  if (cabecalho) {
    cabecalho[0]! &= ~(WEBP_EXIF | WEBP_XMP);
    if (orientacao !== 1) {
      cabecalho[0]! |= WEBP_EXIF;
      blocos.push(blocoWebp("EXIF", tiffDaOrientacao(orientacao)));
    }
    blocos.unshift(blocoWebp("VP8X", cabecalho));
  }
  const saida = juntar([b.subarray(0, 12), ...blocos]);
  visao(saida).setUint32(4, saida.length - 8, true);
  return saida;
}

/** GIF: ficam as cores, os quadros, o tempo e a repetição da animação. Saem comentário, XMP e texto solto. */
function limparGif(b: Uint8Array): Uint8Array<ArrayBuffer> {
  const paleta = (opcoes: number) => (opcoes & 0x80 ? 3 * 2 ** ((opcoes & 7) + 1) : 0);
  // blocos de até 255 bytes, cada um com o tamanho na frente, até um de tamanho zero
  const fimDosDados = (pos: number) => {
    while (b[pos]) pos += b[pos]! + 1;
    if (pos >= b.length) recusar("GIF cortado");
    return pos + 1;
  };
  if (b.length < 14) recusar("GIF cortado");
  let pos = 13 + paleta(b[10]!);
  const partes = [b.subarray(0, pos)];
  let temImagem = false;
  while (b[pos] !== 0x3b) {
    const inicio = pos;
    if (b[pos] === 0x2c) {
      if (pos + 11 > b.length) recusar("GIF cortado");
      pos = fimDosDados(pos + 10 + paleta(b[pos + 9]!) + 1);
      temImagem = true;
    } else if (b[pos] === 0x21) {
      const tipo = b[pos + 1];
      pos = fimDosDados(pos + 2);
      const programa = tipo === 0xff ? texto(b, inicio + 3, 11) : "";
      const repeticao = /^(NETSCAPE2\.0|ANIMEXTS1\.0)$/.test(programa) && pos - inicio === 19;
      // tempo e repetição só no tamanho certo: um pedaço a mais seria dado escondido
      const tempo = tipo === 0xf9 && pos - inicio === 8;
      if (!tempo && !repeticao && programa !== "ICCRGBG1012") continue;
    } else {
      recusar("GIF com bloco desconhecido ou cortado");
    }
    partes.push(b.subarray(inicio, pos));
  }
  if (!temImagem) recusar("GIF sem imagem");
  return juntar([...partes, Uint8Array.of(0x3b)]);
}

export function limparMetadados(bytes: Uint8Array): Uint8Array<ArrayBuffer> {
  if (bytes[0] === 0xff && bytes[1] === 0xd8) return limparJpeg(bytes);
  if (texto(bytes, 0, 8) === PNG) return limparPng(bytes);
  if (bytes.length >= 20 && texto(bytes, 0, 4) === "RIFF" && texto(bytes, 8, 4) === "WEBP")
    return limparWebp(bytes);
  if (/^GIF8[79]a$/.test(texto(bytes, 0, 6))) return limparGif(bytes);
  return recusar("formato que não sabemos limpar");
}
