/**
 * Apoio do e2e fontes-reserva: os blocos da primeira tela, pareados entre a
 * abertura com a fonte da marca e a abertura com a reserva.
 */
export type Bloco = { chave: string; texto: string; y: number; altura: number };

/**
 * Pareia os blocos das duas aberturas (mesma ordem, conferida aqui) e fica com
 * os da primeira tela. Um bloco conta se estiver na tela em QUALQUER das duas
 * aberturas: decidir só pela posição com a marca deixaria passar o bloco que a
 * reserva mostrava na primeira tela e a troca da fonte empurrou para baixo, que
 * é justamente o salto que o teste existe para pegar.
 */
export function blocosDaPrimeiraTela(marca: Bloco[], reserva: Bloco[], alturaDaTela: number) {
  // o pareamento é por índice: listas de tamanhos diferentes não são as mesmas telas
  if (marca.length !== reserva.length)
    throw new Error(
      `as duas aberturas têm ${marca.length} e ${reserva.length} blocos: não dá para parear`,
    );
  const fora = marca.findIndex((b, i) => b.chave !== reserva[i]!.chave);
  if (fora >= 0)
    throw new Error(
      `o bloco ${fora} difere entre as aberturas (${marca[fora]!.chave} x ${reserva[fora]!.chave})`,
    );
  return marca
    .map((b, i) => ({ ...b, reserva: reserva[i]! }))
    .filter((b) => b.y < alturaDaTela || b.reserva.y < alturaDaTela);
}

/** Abaixo disso, a quebra do título muda com uma coluna um pouco mais larga ou mais estreita. */
export const FOLGA_MINIMA = 0.03;

/** A folga do h1 numa fonte: até quanto a coluna pode variar sem mudar a quebra. */
export type FolgaDoH1 = {
  quebras: string;
  /** o texto de cada linha, com o espaço normalizado */
  textos: string[];
  linhas: number;
  coluna: number;
  folga: number;
};

/**
 * Mede, no navegador, a folga do h1 do main: as quebras de linha dele (o índice
 * de cada caractere que abre linha: o que desce mais de meia linha em relação
 * ao anterior) e até
 * quanto a coluna pode ficar mais estreita E mais larga, em passos de 0,5% até
 * 10%, sem as quebras mudarem. É a margem que decide a quebra (a linha mais a
 * próxima palavra contra a coluna), qualquer que seja a linha que está no
 * limite. Autocontida: roda com page.evaluate(medirFolgaDoH1, seletor); sem seletor, o h1 do main.
 */
export function medirFolgaDoH1(seletor = "main h1"): FolgaDoH1 | null {
  const e = document.querySelector<HTMLElement>(seletor);
  if (!e) return null;
  const quebras = () => {
    const faixa = document.createRange();
    const andar = document.createTreeWalker(e, NodeFilter.SHOW_TEXT);
    const abre: number[] = [];
    let indice = 0;
    let anterior: DOMRect | null = null;
    for (let no = andar.nextNode(); no; no = andar.nextNode()) {
      const texto = no as Text;
      for (let k = 0; k < texto.length; k++, indice++) {
        faixa.setStart(texto, k);
        faixa.setEnd(texto, k + 1);
        const caixa = faixa.getClientRects()[0];
        if (!caixa || caixa.height === 0) continue;
        if (anterior && caixa.top > anterior.top + anterior.height / 2) abre.push(indice);
        anterior = caixa;
      }
    }
    return abre.join(",");
  };
  const estilo = getComputedStyle(e);
  const recuo = parseFloat(estilo.paddingLeft) + parseFloat(estilo.paddingRight);
  const coluna = e.getBoundingClientRect().width - recuo - e.offsetWidth + e.clientWidth;
  // sem layout (h1 oculto) não há o que medir: null, e quem chama falha
  if (!(coluna > 0) || e.getClientRects().length === 0) return null;
  const original = e.style.cssText;
  const com = (fator: number) => {
    e.style.maxWidth = "none";
    // com box-sizing border-box (o do Tailwind), a largura inclui recuo e borda
    e.style.boxSizing = "content-box";
    e.style.width = `${coluna * fator}px`;
    return quebras();
  };
  const base = quebras();
  let folga = 0;
  try {
    for (let passo = 1; passo <= 20; passo++) {
      const p = passo * 0.005;
      if (com(1 - p) !== base || com(1 + p) !== base) break;
      folga = p;
    }
  } finally {
    e.style.cssText = original;
  }
  // o texto de cada linha, cortado nas quebras medidas
  const texto = (() => {
    const andar = document.createTreeWalker(e, NodeFilter.SHOW_TEXT);
    let todo = "";
    for (let no = andar.nextNode(); no; no = andar.nextNode()) todo += (no as Text).data;
    return todo;
  })();
  const cortes = [0, ...(base === "" ? [] : base.split(",").map(Number)), texto.length];
  const textos = cortes
    .slice(1)
    .map((fim, i) => texto.slice(cortes[i], fim).replace(/\s+/g, " ").trim());
  return { quebras: base, textos, linhas: textos.length, coluna, folga };
}

/** Uma linha do registro da folga, com o aviso abaixo de 3%. */
export function registroDaFolga(fonte: string, h1: FolgaDoH1): string {
  const pct = (n: number) => `${(n * 100).toFixed(1)}%`;
  const folga = h1.folga >= 0.1 ? "10% ou mais" : pct(h1.folga);
  return `${fonte}: ${h1.linhas} linhas numa coluna de ${h1.coluna.toFixed(1)} px, quebra igual com a coluna ±${folga}${h1.folga < FOLGA_MINIMA ? ` (ABAIXO DE ${pct(FOLGA_MINIMA)})` : ""}`;
}
