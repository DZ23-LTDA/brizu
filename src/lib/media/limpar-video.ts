/**
 * Tira do vídeo MP4 ou MOV (e do áudio MP4) a localização, o aparelho e o programa, sem recodificar. O celular guarda
 * isso em caixas próprias e, às vezes, numa trilha à parte com o caminho percorrido (GPS a cada segundo).
 *
 * Nada muda de lugar: o que sai vira espaço vazio do mesmo tamanho, então imagem e som continuam onde o arquivo diz que
 * estão. Ficam as trilhas de imagem e de som, e dos dados só os pedaços que elas usam: telemetria, legenda e qualquer
 * sobra viram zeros. Vídeo em pedaços (moof, de gravador de tela e de transmissão) é recusado: celular não grava assim.
 * O que não dá para limpar com certeza é recusado.
 */
export class VideoSemLimpezaError extends Error {
  constructor(motivo: string) {
    super(`video_sem_limpeza: ${motivo}`);
    this.name = "VideoSemLimpezaError";
  }
}

const recusar = (motivo: string): never => {
  throw new VideoSemLimpezaError(motivo);
};

type Caixa = { tipo: string; inicio: number; dados: number; fim: number };

/** O que fica dentro de cada caixa. "tref" sai porque pode apontar para trilha apagada. */
const FICAM: Record<string, ReadonlySet<string>> = {
  arquivo: new Set(["ftyp", "moov", "mdat"]),
  moov: new Set(["mvhd", "trak"]),
  trak: new Set(["tkhd", "edts", "mdia", "tapt"]),
  mdia: new Set(["mdhd", "hdlr", "minf"]),
  minf: new Set(["vmhd", "smhd", "hdlr", "dinf", "stbl"]),
  stbl: new Set(
    "stsd stts ctts cslg stsc stsz stco co64 stss stsh stps sdtp sbgp sgpd subs saiz saio".split(
      " ",
    ),
  ),
};
/** Estas podem aparecer mais de uma vez no mesmo lugar; das outras, uma segunda é dado escondido. */
const REPETEM = new Set(["mdat", "trak", "sbgp", "sgpd", "subs", "saiz", "saio"]);
const TRILHAS = new Set(["vide", "soun"]);
/** Vídeo de celular tem dezenas. Muito acima disso é arquivo feito para prender o servidor. */
const MAXIMO_DE_CAIXAS = 5_000;
/** Vídeo comum tem um bloco de dados ("mdat"), às vezes dois. */
const MAXIMO_DE_BLOCOS_DE_DADOS = 10;

export function limparVideo(original: Uint8Array): Uint8Array<ArrayBuffer> {
  const b = new Uint8Array(original);
  const v = new DataView(b.buffer);
  const tipoEm = (i: number) => String.fromCharCode(...b.subarray(i, i + 4));

  let lidas = 0;
  function caixas(inicio: number, fim: number): Caixa[] {
    const lista: Caixa[] = [];
    let pos = inicio;
    while (pos < fim) {
      if (++lidas > MAXIMO_DE_CAIXAS) recusar("caixas demais");
      if (pos + 8 > fim) recusar("caixa cortada");
      let tamanho = v.getUint32(pos);
      let cabecalho = 8;
      if (tamanho === 1) {
        if (pos + 16 > fim) recusar("caixa cortada");
        tamanho = Number(v.getBigUint64(pos + 8));
        cabecalho = 16;
      } else if (tamanho === 0) {
        tamanho = fim - pos; // vai até o fim do arquivo
      }
      if (tamanho < cabecalho || pos + tamanho > fim) recusar("caixa cortada");
      lista.push({
        tipo: tipoEm(pos + 4),
        inicio: pos,
        dados: pos + cabecalho,
        fim: pos + tamanho,
      });
      pos += tamanho;
    }
    return lista;
  }

  function esvaziar(c: Caixa) {
    b.fill(0, c.dados, c.fim);
    b.set([0x66, 0x72, 0x65, 0x65], c.inicio + 4); // "free"
  }

  /** Do leitor da trilha fica só o tipo: o nome é texto livre, e alguns aparelhos se identificam ali. */
  const semNome = (leitor: Caixa) => b.fill(0, Math.min(leitor.dados + 12, leitor.fim), leitor.fim);

  /** Esvazia o que não é conhecido e devolve o que ficou. */
  function manterSo(pai: string, inicio: number, fim: number): Caixa[] {
    const vistas = new Set<string>();
    return caixas(inicio, fim).filter((c) => {
      if (!FICAM[pai]!.has(c.tipo)) {
        esvaziar(c);
        return false;
      }
      if (vistas.has(c.tipo) && !REPETEM.has(c.tipo)) recusar(`duas caixas ${c.tipo}`);
      vistas.add(c.tipo);
      return true;
    });
  }

  /** A única caixa desse tipo: numa segunda, o que ela guarda passaria sem limpeza. */
  function dentro(c: Caixa, tipo: string): Caixa {
    const achadas = caixas(c.dados, c.fim).filter((f) => f.tipo === tipo);
    return achadas.length === 1 ? achadas[0]! : recusar(`${achadas.length} caixas ${tipo}`);
  }

  /** O nome do compressor (32 letras em cada formato de imagem) diz o programa ou o aparelho. */
  function semCompressor(formatos: Caixa) {
    if (formatos.dados + 8 > formatos.fim) recusar("formatos cortados");
    for (const f of caixas(formatos.dados + 8, formatos.fim)) {
      if (f.inicio + 82 > f.fim) recusar("formato cortado");
      b.fill(0, f.inicio + 50, f.inicio + 82);
    }
  }

  let copiados = 0;
  function devolver(inicio: number, tamanho: number) {
    copiados += tamanho;
    // a soma limitada também impede que pedaços repetidos prendam o servidor
    const cabe = blocosDeDados.some((d) => inicio >= d.dados && inicio + tamanho <= d.fim);
    if (!cabe || copiados > b.length) recusar("trilha fora dos dados");
    b.set(original.subarray(inicio, inicio + tamanho), inicio);
  }

  /** Devolve aos dados, já zerados, os pedaços que esta trilha usa. */
  function devolverTrilha(indice: Caixa, som: boolean) {
    const tabela = caixas(indice.dados, indice.fim);
    const ler = (tipo: string, colunas: number, cabecalho = 8) => {
      const c = tabela.find((t) => t.tipo === tipo);
      if (!c) return null;
      const base = c.dados + cabecalho;
      if (base > c.fim) recusar("tabela cortada");
      const linhas = v.getUint32(base - 4);
      // no stsz, este campo é o tamanho único das amostras; com ele não há tabela
      const igual = tipo === "stsz" ? v.getUint32(c.dados + 4) : 0;
      if (!igual && base + linhas * colunas * 4 > c.fim) recusar("tabela cortada");
      return {
        linhas,
        igual,
        em: (l: number, col = 0) => v.getUint32(base + (l * colunas + col) * 4),
      };
    };
    const grandes = ler("co64", 2);
    const pequenas = ler("stco", 1);
    if (grandes && pequenas) recusar("duas tabelas de posições");
    const pedacos = grandes ?? pequenas ?? recusar("sem posições");
    const grupos = ler("stsc", 3) ?? recusar("sem grupos");
    const tamanhos = ler("stsz", 1, 12) ?? recusar("sem tamanhos");
    // em MOV com som sem compressão, 1 não é o tamanho de verdade
    if (som && tamanhos.igual === 1) recusar("som de tamanho desconhecido");

    let amostra = 0;
    let grupo = -1;
    for (let p = 0; p < pedacos.linhas; p++) {
      while (grupo + 1 < grupos.linhas && grupos.em(grupo + 1) <= p + 1) grupo++;
      if (grupo < 0) recusar("grupos fora de ordem");
      const quantas = Math.min(grupos.em(grupo, 1), tamanhos.linhas - amostra);
      let tamanho = tamanhos.igual * quantas;
      if (!tamanhos.igual) for (let i = 0; i < quantas; i++) tamanho += tamanhos.em(amostra + i);
      amostra += quantas;
      const inicio = grandes ? pedacos.em(p) * 2 ** 32 + pedacos.em(p, 1) : pedacos.em(p);
      if (tamanho > 0) devolver(inicio, tamanho);
    }
    if (amostra !== tamanhos.linhas) recusar("trilha com pedaços que não achamos");
  }

  if (caixas(0, b.length).some((c) => c.tipo === "moof")) recusar("vídeo em pedaços");
  const topo = manterSo("arquivo", 0, b.length);
  const filme = topo.filter((c) => c.tipo === "moov");
  if (topo[0]?.tipo !== "ftyp" || filme.length !== 1) recusar("não é um vídeo que conhecemos");
  const blocosDeDados = topo.filter((c) => c.tipo === "mdat");
  if (blocosDeDados.length > MAXIMO_DE_BLOCOS_DE_DADOS) recusar("blocos de dados demais");
  for (const d of blocosDeDados) b.fill(0, d.dados, d.fim);

  let ficaram = 0;
  for (const trilha of manterSo("moov", filme[0]!.dados, filme[0]!.fim)) {
    if (trilha.tipo !== "trak") continue;
    const midia = dentro(trilha, "mdia");
    const leitor = dentro(midia, "hdlr");
    if (leitor.dados + 12 > leitor.fim) recusar("trilha cortada");
    const tipo = tipoEm(leitor.dados + 8);
    if (!TRILHAS.has(tipo)) {
      esvaziar(trilha);
      continue;
    }
    ficaram++;
    semNome(leitor);
    manterSo("trak", trilha.dados, trilha.fim);
    manterSo("mdia", midia.dados, midia.fim);
    const info = dentro(midia, "minf");
    for (const c of manterSo("minf", info.dados, info.fim)) if (c.tipo === "hdlr") semNome(c);
    const indice = dentro(info, "stbl");
    manterSo("stbl", indice.dados, indice.fim);
    if (tipo === "vide") semCompressor(dentro(indice, "stsd"));
    devolverTrilha(indice, tipo === "soun");
  }
  if (!ficaram) recusar("sem imagem nem som");
  return b;
}
