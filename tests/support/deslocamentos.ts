/**
 * CLS pelas entradas layout-shift do navegador, do jeito que o Chrome e o
 * Lighthouse somam: deslocamentos com até 1 s entre um e outro formam uma
 * janela, e a janela fecha aos 5 s; o CLS é a soma da pior janela. Deslocamento
 * logo depois de um toque ou tecla (hadRecentInput) não conta. Fica fora do spec
 * para o unit provar a soma sem abrir navegador.
 */

export type Retangulo = { x: number; y: number; largura: number; altura: number };

export type Fonte = {
  /** Seletor curto do nó (tag, id, data-testid, classes), do <body> até ele. */
  seletor: string;
  /** O começo do texto do nó, para achar na tela. */
  texto: string;
  antes: Retangulo;
  depois: Retangulo;
};

export type Deslocamento = {
  valor: number;
  /** Quando aconteceu, em ms desde o início da navegação. */
  instante: number;
  entradaRecente: boolean;
  fontes: Fonte[];
};

/** Intervalo máximo entre dois deslocamentos da mesma janela (ms). */
export const INTERVALO_DA_JANELA_MS = 1_000;
/** Duração máxima de uma janela (ms). */
export const DURACAO_DA_JANELA_MS = 5_000;

/** A pior janela: a soma (o CLS) e os deslocamentos que a formam, em ordem. */
export function piorJanela(deslocamentos: readonly Deslocamento[]): {
  cls: number;
  deslocamentos: Deslocamento[];
} {
  const contam = deslocamentos
    .filter((d) => !d.entradaRecente)
    .sort((a, b) => a.instante - b.instante);
  let pior: Deslocamento[] = [];
  let piorSoma = 0;
  let atual: Deslocamento[] = [];
  let soma = 0;
  for (const d of contam) {
    const primeiro = atual[0];
    const ultimo = atual[atual.length - 1];
    const cabe =
      primeiro !== undefined &&
      ultimo !== undefined &&
      d.instante - ultimo.instante < INTERVALO_DA_JANELA_MS &&
      d.instante - primeiro.instante < DURACAO_DA_JANELA_MS;
    if (cabe) {
      atual.push(d);
      soma += d.valor;
    } else {
      atual = [d];
      soma = d.valor;
    }
    if (soma > piorSoma) {
      piorSoma = soma;
      pior = [...atual];
    }
  }
  return { cls: piorSoma, deslocamentos: pior };
}

const ret = (r: Retangulo) => `${r.x},${r.y} ${r.largura}x${r.altura}`;

/** A lista legível de quem se deslocou, para a mensagem da reprovação. */
export function descreverDeslocamentos(deslocamentos: readonly Deslocamento[]): string {
  return deslocamentos
    .map((d) => {
      const fontes = d.fontes.length
        ? d.fontes
            .map(
              (f) =>
                `    ${f.seletor}${f.texto ? ` "${f.texto}"` : ""}: ${ret(f.antes)} -> ${ret(f.depois)}`,
            )
            .join("\n")
        : "    (o navegador não disse o nó)";
      return `  ${d.valor.toFixed(4)} aos ${Math.round(d.instante)} ms\n${fontes}`;
    })
    .join("\n");
}
