/**
 * Os blocos da troca da Inter (E4d, src/lib/fontes-adiadas.ts).
 *
 * Trocar a Inter de uma vez recalculava estilo e layout de todo elemento que
 * herda a fonte do body, numa tarefa longa só. A troca vai então por blocos, e
 * este módulo decide quais são e em que ordem:
 * - um bloco é o cabeçalho, cada filho do <main> ou o rodapé, sem repetir quem
 *   está dentro de outro bloco (um <header> de cartão vai com a seção dele);
 * - um bloco com mais de ELEMENTOS_POR_BLOCO elementos é quebrado nos filhos,
 *   porque o custo da troca segue o número de elementos que mudam de fonte;
 * - blocos pequenos vizinhos vão juntos num passo só, até ELEMENTOS_POR_BLOCO
 *   (uma lista de 151 itens não vira 151 passos);
 * - a ordem: os passos da primeira tela, depois os outros, na ordem do
 *   documento; um passo não mistura os dois.
 *
 * particionarBlocos é pura: lê a árvore por um acesso (ArvoreDosBlocos), então
 * roda sem navegador nos testes. arvoreDoDocumento é o acesso ao DOM.
 */

/** Teto de elementos de um passo: bloco maior é quebrado nos filhos, e os pequenos se juntam até ele. */
export const ELEMENTOS_POR_BLOCO = 150;

/** Onde começam os blocos: estrutura da página, sem nome de página nenhuma. */
export const SELETOR_DOS_BLOCOS = "body header, main > *, body footer";

/** O que a partição precisa saber de cada nó. */
export interface ArvoreDosBlocos<No> {
  /** os candidatos a bloco, na ordem do documento */
  candidatos: () => No[];
  filhos: (no: No) => No[];
  /** quantos elementos há dentro do nó */
  elementos: (no: No) => number;
  /** o nó contém o outro (ou é ele) */
  contem: (no: No, outro: No) => boolean;
  /** topo e base na tela, em px, como getBoundingClientRect */
  faixa: (no: No) => { topo: number; base: number };
  /**
   * o nó acima (opcional): com ele, saber se um nó está dentro de outro do
   * conjunto custa a altura da árvore, e não um contem() por par
   */
  pai?: (no: No) => No | null | undefined;
}

/**
 * Os passos da troca, cada um com os blocos que trocam juntos: a primeira tela
 * antes, depois o resto. Um bloco dentro de um já feito (feitos) não volta.
 */
export function particionarBlocos<No>(
  arvore: ArvoreDosBlocos<No>,
  alturaDaTela: number,
  feitos: readonly No[] = [],
): No[][] {
  // cada leitura do DOM uma vez por partição: contar os elementos e medir a
  // faixa percorrem o nó, e a partição roda a cada passo da troca
  const contagem = new Map<No, number>();
  const elementos = (no: No) => {
    let n = contagem.get(no);
    if (n === undefined) contagem.set(no, (n = arvore.elementos(no)));
    return n;
  };
  const candidatos = arvore.candidatos();
  // um teste "está dentro de algum nó do conjunto" (ele mesmo incluído, se
  // proprio): com pai(), um Set e a subida pela árvore; sem, um contem() por par
  const dentroDe = (conjunto: readonly No[], proprio: boolean) => {
    const { pai } = arvore;
    if (!pai)
      return (no: No) => conjunto.some((o) => (proprio || o !== no) && arvore.contem(o, no));
    const nos = new Set(conjunto);
    return (no: No) => {
      for (
        let acima = proprio ? no : pai(no);
        acima !== null && acima !== undefined;
        acima = pai(acima)
      )
        if (nos.has(acima)) return true;
      return false;
    };
  };
  const dentroDeCandidato = dentroDe(candidatos, false);
  const raizes = candidatos.filter((no) => !dentroDeCandidato(no));
  const blocos: No[] = [];
  const quebrar = (no: No) => {
    const filhos = arvore.filhos(no);
    if (filhos.length > 0 && elementos(no) > ELEMENTOS_POR_BLOCO) filhos.forEach(quebrar);
    else blocos.push(no);
  };
  raizes.forEach(quebrar);
  const dentroDeFeito = dentroDe(feitos, true);
  const faltam = blocos.filter((no) => !dentroDeFeito(no));
  const naTela = new Set(
    faltam.filter((no) => {
      const { topo, base } = arvore.faixa(no);
      return base > 0 && topo < alturaDaTela;
    }),
  );
  const juntar = (lista: No[]) => {
    const passos: No[][] = [];
    let atual: No[] = [];
    let tamanho = 0;
    for (const no of lista) {
      const deste = elementos(no) + 1;
      if (atual.length > 0 && tamanho + deste > ELEMENTOS_POR_BLOCO) {
        passos.push(atual);
        atual = [];
        tamanho = 0;
      }
      atual.push(no);
      tamanho += deste;
    }
    if (atual.length > 0) passos.push(atual);
    return passos;
  };
  return [
    ...juntar(faltam.filter((no) => naTela.has(no))),
    ...juntar(faltam.filter((no) => !naTela.has(no))),
  ];
}

/** O acesso ao DOM; sem querySelectorAll (documento de teste), nenhum. */
export function arvoreDoDocumento(
  documento: Partial<Pick<Document, "querySelectorAll">>,
): ArvoreDosBlocos<Element> | null {
  const consultar = documento.querySelectorAll?.bind(documento);
  if (!consultar) return null;
  return {
    candidatos: () => [...consultar(SELETOR_DOS_BLOCOS)],
    filhos: (no) => [...no.children],
    elementos: (no) => no.getElementsByTagName("*").length,
    contem: (no, outro) => no.contains(outro),
    pai: (no) => no.parentElement,
    faixa: (no) => {
      const r = no.getBoundingClientRect();
      return { topo: r.top, base: r.bottom };
    },
  };
}
