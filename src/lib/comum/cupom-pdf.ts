/**
 * Cupom da comanda em PDF, sem dependência e sem fonte embutida (R66): Helvetica no A4 e
 * Courier na bobina, que todo leitor de PDF já tem. Quem chama entrega os textos prontos
 * (valores e datas já formatados); aqui só se decide onde cada um vai.
 *
 * O arquivo sai inteiro em ASCII (acentos como escape octal), então posição em caracteres é
 * posição em bytes, que é o que a tabela de referências do PDF exige.
 */
import { NAO_E_NOTA_FISCAL } from "@/lib/comum/nota-fiscal";
import { PAPEIS, type Papel } from "@/lib/comum/papel-do-cupom";

type ItemDoCupom = {
  descricao: string;
  quantidade: number;
  unitario?: string;
  total: string;
};

type TotalDoCupom = { rotulo: string; valor: string; destaque?: boolean };

export type CupomDoPdf = {
  estabelecimento: string;
  /** Razão social, CNPJ: uma linha cada. */
  dadosDoEstabelecimento: string[];
  /** Identifica a comanda e vira o título do arquivo. */
  titulo: string;
  /** Fechamento, cliente, profissional: uma linha cada. */
  dados: string[];
  itens: ItemDoCupom[];
  totais: TotalDoCupom[];
  notas: string[];
  emissao: string;
};

type Operacao =
  | {
      tipo: "texto";
      x: number;
      y: number;
      texto: string;
      negrito: boolean;
      tamanho: number;
      cinza: number;
    }
  | { tipo: "traco"; x: number; y: number; largura: number; cinza: number }
  | { tipo: "faixa"; x: number; y: number; largura: number; altura: number };

/** `y` das operações é medido do topo; o PDF mede de baixo e a troca é feita na escrita. */
type Pagina = { largura: number; altura: number; operacoes: Operacao[] };

type Medir = (texto: string) => number;

const PONTOS_POR_MM = 72 / 25.4;

// Posições 0x80–0x9F do WinAnsi (cp1252); o resto da tabela coincide com o Unicode.
const WIN_ANSI_EXTRAS = new Map<string, number>([
  ["€", 0x80],
  ["‚", 0x82],
  ["ƒ", 0x83],
  ["„", 0x84],
  ["…", 0x85],
  ["†", 0x86],
  ["‡", 0x87],
  ["ˆ", 0x88],
  ["‰", 0x89],
  ["Š", 0x8a],
  ["‹", 0x8b],
  ["Œ", 0x8c],
  ["Ž", 0x8e],
  ["‘", 0x91],
  ["’", 0x92],
  ["“", 0x93],
  ["”", 0x94],
  ["•", 0x95],
  ["–", 0x96],
  ["—", 0x97],
  ["˜", 0x98],
  ["™", 0x99],
  ["š", 0x9a],
  ["›", 0x9b],
  ["œ", 0x9c],
  ["ž", 0x9e],
  ["Ÿ", 0x9f],
]);

function byteDe(caractere: string): number | undefined {
  const codigo = caractere.charCodeAt(0);
  if (
    caractere.length === 1 &&
    ((codigo >= 32 && codigo <= 126) || (codigo >= 160 && codigo <= 255))
  )
    return codigo;
  return WIN_ANSI_EXTRAS.get(caractere);
}

/** Deixa só o que as fontes do PDF desenham; o que não desenham vira "?". */
function limpar(texto: string): string {
  const normalizado = texto
    .normalize("NFC")
    // Seletores de variação e junções de emoji somem, para um emoji virar um "?" só.
    .replace(/\p{Default_Ignorable_Code_Point}/gu, "")
    .replace(/[\t\n\r\u2028\u2029]/g, " ")
    .replace(/\u202f/g, "\u00a0")
    .replace(/\u2212/g, "-");
  return Array.from(normalizado, (c) => (byteDe(c) === undefined ? "?" : c)).join("");
}

function limparCupom(c: CupomDoPdf): CupomDoPdf {
  return {
    estabelecimento: limpar(c.estabelecimento),
    dadosDoEstabelecimento: c.dadosDoEstabelecimento.map(limpar),
    titulo: limpar(c.titulo),
    dados: c.dados.map(limpar),
    itens: c.itens.map((i) => ({
      descricao: limpar(i.descricao),
      quantidade: i.quantidade,
      unitario: i.unitario === undefined ? undefined : limpar(i.unitario),
      total: limpar(i.total),
    })),
    totais: c.totais.map((t) => ({ ...t, rotulo: limpar(t.rotulo), valor: limpar(t.valor) })),
    notas: c.notas.map(limpar),
    emissao: limpar(c.emissao),
  };
}

// Larguras em milésimos do tamanho (métricas AFM da Adobe), dos bytes 32 a 255 do WinAnsi.
const HELVETICA = [
  278, 278, 355, 556, 556, 889, 667, 191, 333, 333, 389, 584, 278, 333, 278, 278, 556, 556, 556,
  556, 556, 556, 556, 556, 556, 556, 278, 278, 584, 584, 584, 556, 1015, 667, 667, 722, 722, 667,
  611, 778, 722, 278, 500, 667, 556, 833, 722, 778, 667, 778, 722, 667, 611, 722, 667, 944, 667,
  667, 611, 278, 278, 278, 469, 556, 333, 556, 556, 500, 556, 556, 278, 556, 556, 222, 222, 500,
  222, 833, 556, 556, 556, 556, 333, 500, 278, 556, 500, 722, 500, 500, 500, 334, 260, 334, 584, 0,
  556, 0, 222, 556, 333, 1000, 556, 556, 333, 1000, 667, 333, 1000, 0, 611, 0, 0, 222, 222, 333,
  333, 350, 556, 1000, 333, 1000, 500, 333, 944, 0, 500, 667, 278, 333, 556, 556, 556, 556, 260,
  556, 333, 737, 370, 556, 584, 333, 737, 333, 400, 584, 333, 333, 333, 556, 537, 278, 333, 333,
  365, 556, 834, 834, 834, 611, 667, 667, 667, 667, 667, 667, 1000, 722, 667, 667, 667, 667, 278,
  278, 278, 278, 722, 722, 778, 778, 778, 778, 778, 584, 778, 722, 722, 722, 722, 667, 667, 611,
  556, 556, 556, 556, 556, 556, 889, 500, 556, 556, 556, 556, 278, 278, 278, 278, 556, 556, 556,
  556, 556, 556, 556, 584, 611, 556, 556, 556, 556, 500, 556, 500,
];

const HELVETICA_NEGRITO = [
  278, 333, 474, 556, 556, 889, 722, 238, 333, 333, 389, 584, 278, 333, 278, 278, 556, 556, 556,
  556, 556, 556, 556, 556, 556, 556, 333, 333, 584, 584, 584, 611, 975, 722, 722, 722, 722, 667,
  611, 778, 722, 278, 556, 722, 611, 833, 722, 778, 667, 778, 722, 667, 611, 722, 667, 944, 667,
  667, 611, 333, 278, 333, 584, 556, 333, 556, 611, 556, 611, 556, 333, 611, 611, 278, 278, 556,
  278, 889, 611, 611, 611, 611, 389, 556, 333, 611, 556, 778, 556, 556, 500, 389, 280, 389, 584, 0,
  556, 0, 278, 556, 500, 1000, 556, 556, 333, 1000, 667, 333, 1000, 0, 611, 0, 0, 278, 278, 500,
  500, 350, 556, 1000, 333, 1000, 556, 333, 944, 0, 500, 667, 278, 333, 556, 556, 556, 556, 280,
  556, 333, 737, 370, 556, 584, 333, 737, 333, 400, 584, 333, 333, 333, 611, 556, 278, 333, 333,
  365, 556, 834, 834, 834, 611, 722, 722, 722, 722, 722, 722, 1000, 722, 667, 667, 667, 667, 278,
  278, 278, 278, 722, 722, 778, 778, 778, 778, 778, 584, 778, 722, 722, 722, 722, 667, 667, 611,
  556, 556, 556, 556, 556, 556, 889, 556, 556, 556, 556, 556, 278, 278, 278, 278, 611, 611, 611,
  611, 611, 611, 611, 584, 611, 611, 611, 611, 611, 556, 611, 556,
];

function medirHelvetica(tamanho: number, negrito = false): Medir {
  const tabela = negrito ? HELVETICA_NEGRITO : HELVETICA;
  return (texto) => {
    let soma = 0;
    for (const c of texto) soma += tabela[byteDe(c)! - 32]!;
    return (soma * tamanho) / 1000;
  };
}

/**
 * Quebra nos espaços comuns (o espaço fixo de "R$ 10,00" não quebra). Palavra maior que a
 * linha é cortada, para nunca sair da folha.
 */
function quebrar(texto: string, maximo: number, medir: Medir): string[] {
  const linhas: string[] = [];
  let atual = "";
  for (const palavra of texto.split(" ").filter(Boolean)) {
    const junta = atual ? `${atual} ${palavra}` : palavra;
    if (medir(junta) <= maximo) {
      atual = junta;
      continue;
    }
    if (atual) linhas.push(atual);
    atual = palavra;
    for (;;) {
      // Soma letra a letra só até encher a linha: uma palavra enorme não é medida de novo.
      let largura = 0;
      let corte = 0;
      while (corte < atual.length && (largura += medir(atual.charAt(corte))) <= maximo) corte++;
      if (corte === atual.length) break;
      // Pelo menos uma letra por linha, para o corte sempre avançar.
      linhas.push(atual.slice(0, Math.max(1, corte)));
      atual = atual.slice(Math.max(1, corte));
    }
  }
  if (atual) linhas.push(atual);
  return linhas;
}

function paginasA4(c: CupomDoPdf): Pagina[] {
  const largura = 210 * PONTOS_POR_MM;
  const altura = 297 * PONTOS_POR_MM;
  const util = PAPEIS.a4.util * PONTOS_POR_MM;
  const esquerda = (largura - util) / 2;
  const direita = esquerda + util;
  const margem = esquerda;

  const linhasDaEmissao = quebrar(c.emissao, util, medirHelvetica(8));
  const alturaDoRodape = 24 + linhasDaEmissao.length * 11;
  const limite = altura - margem - alturaDoRodape - 8;

  const paginas: Pagina[] = [];
  let y = margem;

  const escrever = (
    texto: string,
    x: number,
    topo: number,
    tamanho: number,
    {
      negrito = false,
      cinza = 0,
      fimEm,
    }: { negrito?: boolean; cinza?: number; fimEm?: number } = {},
  ) => {
    pagina.operacoes.push({
      tipo: "texto",
      x: fimEm === undefined ? x : fimEm - medirHelvetica(tamanho, negrito)(texto),
      y: topo + tamanho * 0.85,
      texto,
      negrito,
      tamanho,
      cinza,
    });
  };
  const traco = (topo: number, cinza: number) => {
    pagina.operacoes.push({ tipo: "traco", x: esquerda, y: topo, largura: util, cinza });
  };
  const abrirPagina = (): Pagina => {
    const nova: Pagina = { largura, altura, operacoes: [] };
    paginas.push(nova);
    y = margem;
    return nova;
  };
  let pagina = abrirPagina();
  /** Onde o conteúdo começa da segunda folha em diante, abaixo da linha de continuação. */
  const topoDaContinuacao = margem + 24;
  const continuarEmOutraPagina = () => {
    const seguinte = paginas[paginas.indexOf(pagina) + 1];
    if (seguinte) {
      pagina = seguinte;
    } else {
      pagina = abrirPagina();
      // Uma linha só: o nome inteiro está na primeira folha.
      const continuacao = `${c.titulo} (continuação) — ${c.estabelecimento}`;
      const [linha = ""] = quebrar(continuacao, util, medirHelvetica(9, true));
      escrever(linha, esquerda, y, 9, { negrito: true });
      traco(y + 14, 0.6);
    }
    y = topoDaContinuacao;
  };
  const caber = (alturaDoBloco: number) => {
    if (y + alturaDoBloco > limite) continuarEmOutraPagina();
  };
  /** Bloco de até meia folha passa inteiro para a seguinte; maior que isso é repartido. */
  const inteiro = (alturaDoBloco: number) => alturaDoBloco <= limite / 2;

  // Cabeçalho: estabelecimento à esquerda, identificação da comanda à direita. Cada coluna
  // desce por conta própria e vira a folha se um texto enorme não couber.
  const colunaDoCabecalho = (
    primeiro: { texto: string; tamanho: number; passo: number },
    demais: string[],
    larguraDaColuna: number,
    fimEm?: number,
  ) => {
    pagina = paginas[0]!;
    y = margem;
    const blocos = [
      { ...primeiro, negrito: true, cinza: 0 },
      ...demais.map((texto) => ({ texto, tamanho: 9, passo: 12, negrito: false, cinza: 0.3 })),
    ];
    for (const { texto, tamanho, passo, negrito, cinza } of blocos) {
      for (const linha of quebrar(texto, larguraDaColuna, medirHelvetica(tamanho, negrito))) {
        caber(passo);
        escrever(linha, esquerda, y, tamanho, { negrito, cinza, fimEm });
        y += passo;
      }
    }
    return { folha: paginas.indexOf(pagina), y };
  };
  const doEstabelecimento = colunaDoCabecalho(
    { texto: c.estabelecimento, tamanho: 16, passo: 20 },
    c.dadosDoEstabelecimento,
    util * 0.56,
  );
  const daComanda = colunaDoCabecalho(
    { texto: c.titulo, tamanho: 12, passo: 16 },
    c.dados,
    util * 0.4,
    direita,
  );
  const fimDoCabecalho = [doEstabelecimento, daComanda].sort(
    (a, b) => a.folha - b.folha || a.y - b.y,
  )[1]!;
  pagina = paginas[fimDoCabecalho.folha]!;
  y = fimDoCabecalho.y + 8;
  traco(y, 0);
  y += 16;

  // Tabela: as colunas de número medem o maior conteúdo; a descrição fica com o resto.
  const coluna = (titulo: string, valores: string[]) =>
    valores.reduce(
      (maior, valor) => Math.max(maior, medirHelvetica(10)(valor)),
      medirHelvetica(9, true)(titulo),
    ) + 16;
  const comUnitario = c.itens.some((i) => i.unitario !== undefined);
  const larguraDoTotal = coluna(
    "Total",
    c.itens.map((i) => i.total),
  );
  const larguraDoUnitario = comUnitario
    ? coluna(
        "Valor unit.",
        c.itens.map((i) => i.unitario ?? ""),
      )
    : 0;
  const larguraDaQuantidade = coluna(
    "Qtd.",
    c.itens.map((i) => String(i.quantidade)),
  );
  const fimDoTotal = direita - 6;
  const fimDoUnitario = direita - larguraDoTotal - 6;
  const fimDaQuantidade = direita - larguraDoTotal - larguraDoUnitario - 6;
  const larguraDaDescricao = util - larguraDoTotal - larguraDoUnitario - larguraDaQuantidade - 6;

  const cabecalhoDaTabela = () => {
    pagina.operacoes.push({ tipo: "faixa", x: esquerda, y, largura: util, altura: 18 });
    const opcoes = { negrito: true };
    escrever("Descrição", esquerda + 6, y + 5, 9, opcoes);
    escrever("Qtd.", 0, y + 5, 9, { ...opcoes, fimEm: fimDaQuantidade });
    if (comUnitario) escrever("Valor unit.", 0, y + 5, 9, { ...opcoes, fimEm: fimDoUnitario });
    escrever("Total", 0, y + 5, 9, { ...opcoes, fimEm: fimDoTotal });
    y += 22;
  };

  const itens = c.itens.map((item) => {
    const quebrada = quebrar(item.descricao, larguraDaDescricao, medirHelvetica(10));
    const linhas = quebrada.length ? quebrada : [""];
    return { item, linhas, alturaDaLinha: linhas.length * 13 + 7 };
  });
  const continuarATabela = () => {
    continuarEmOutraPagina();
    cabecalhoDaTabela();
  };
  const primeiro = itens[0]?.alturaDaLinha ?? 0;
  caber(22 + (inteiro(primeiro) ? primeiro : 13));
  cabecalhoDaTabela();
  for (const { item, linhas, alturaDaLinha } of itens) {
    if (y + alturaDaLinha > limite && inteiro(alturaDaLinha)) continuarATabela();
    for (const [indice, linha] of linhas.entries()) {
      if (y + 13 > limite) continuarATabela();
      if (indice === 0) {
        escrever(String(item.quantidade), 0, y, 10, { fimEm: fimDaQuantidade });
        if (item.unitario !== undefined)
          escrever(item.unitario, 0, y, 10, { fimEm: fimDoUnitario });
        escrever(item.total, 0, y, 10, { fimEm: fimDoTotal });
      }
      escrever(linha, esquerda + 6, y, 10);
      y += 13;
    }
    traco(y + 1, 0.82);
    y += 7;
  }

  // Totais num bloco à direita, sem se separar entre páginas.
  const larguraDoBloco = util * 0.55;
  const inicioDoBloco = direita - larguraDoBloco;
  const totais = c.totais.map((total) => {
    const tamanho = total.destaque ? 12 : 10;
    const negrito = Boolean(total.destaque);
    const larguraDoValor = medirHelvetica(tamanho, negrito)(total.valor);
    const quebrado = quebrar(
      total.rotulo,
      larguraDoBloco - larguraDoValor - 24,
      medirHelvetica(tamanho, negrito),
    );
    const rotulos = quebrado.length ? quebrado : [""];
    const passo = tamanho + 3;
    // Folga em volta do texto: o destaque ganha faixa.
    const [acima, abaixo] = total.destaque ? [3, 5] : [0, 3];
    const alturaDoTotal = acima + rotulos.length * passo + abaixo;
    return { total, tamanho, negrito, rotulos, passo, acima, abaixo, alturaDoTotal };
  });
  y += 6;
  const alturaDosTotais = totais.reduce((soma, t) => soma + t.alturaDoTotal, 0);
  if (inteiro(alturaDosTotais)) caber(alturaDosTotais);
  for (const t of totais) {
    if (inteiro(t.alturaDoTotal)) caber(t.alturaDoTotal);
    t.rotulos.forEach((rotulo, indice) => {
      caber(t.acima + t.passo);
      const topo = y + t.acima;
      if (t.total.destaque)
        pagina.operacoes.push({
          tipo: "faixa",
          x: inicioDoBloco,
          y,
          largura: larguraDoBloco,
          // uma faixa por linha: juntas cobrem o rótulo, mesmo repartido entre folhas
          altura: t.acima + t.passo + (indice === t.rotulos.length - 1 ? 3 : 0),
        });
      const opcoes = { negrito: t.negrito };
      if (indice === 0)
        escrever(t.total.valor, 0, topo, t.tamanho, { ...opcoes, fimEm: fimDoTotal });
      escrever(rotulo, inicioDoBloco + 6, topo, t.tamanho, opcoes);
      y += t.passo;
    });
    y += t.acima + t.abaixo;
  }

  y += 10;
  for (const nota of c.notas) {
    for (const linha of quebrar(nota, util, medirHelvetica(9))) {
      caber(12);
      escrever(linha, esquerda, y, 9, { cinza: 0.2 });
      y += 12;
    }
  }

  // Rodapé por último: só aqui se sabe o total de páginas.
  paginas.forEach((atual, indice) => {
    pagina = atual;
    let topo = altura - margem - alturaDoRodape;
    traco(topo, 0.6);
    topo += 8;
    escrever(NAO_E_NOTA_FISCAL, esquerda, topo, 10, { negrito: true });
    escrever(`Página ${indice + 1} de ${paginas.length}`, 0, topo, 8, {
      cinza: 0.3,
      fimEm: direita,
    });
    topo += 15;
    for (const linha of linhasDaEmissao) {
      escrever(linha, esquerda, topo, 8, { cinza: 0.3 });
      topo += 11;
    }
  });
  return paginas;
}

// Courier: todo caractere tem 0,6 do tamanho. Dá 40 colunas em 80 mm e 28 em 58 mm.
const TAMANHO_NA_BOBINA = { "80": 8.5, "58": 8 } as const;

/** Uma página só, da altura do conteúdo: bobina não tem quebra de página. */
function paginaDaBobina(c: CupomDoPdf, papel: Exclude<Papel, "a4">): Pagina {
  const largura = Number(papel) * PONTOS_POR_MM;
  const util = PAPEIS[papel].util * PONTOS_POR_MM;
  const esquerda = (largura - util) / 2;
  const tamanho = TAMANHO_NA_BOBINA[papel];
  const caractere = tamanho * 0.6;
  const colunas = Math.floor(util / caractere);
  const passo = tamanho * 1.3;
  const operacoes: Operacao[] = [];
  let y = 4 * PONTOS_POR_MM;

  const linha = (texto: string, negrito = false, recuo = 0) => {
    operacoes.push({
      tipo: "texto",
      x: esquerda + recuo * caractere,
      y: y + tamanho * 0.85,
      texto,
      negrito,
      tamanho,
      cinza: 0,
    });
    y += passo;
  };
  const partir = (texto: string) => quebrar(texto, colunas, (t) => t.length);
  const corrido = (texto: string, negrito = false) =>
    partir(texto).forEach((l) => linha(l, negrito));
  const centralizado = (texto: string, negrito = false) =>
    partir(texto).forEach((l) => linha(l, negrito, (colunas - l.length) / 2));
  /** Texto à esquerda e valor à direita na mesma linha; sem espaço, o valor desce. */
  const par = (rotulo: string, valor: string, negrito = false) => {
    const linhas = partir(rotulo);
    const ultima = linhas.pop() ?? "";
    linhas.forEach((l) => linha(l, negrito));
    if (ultima.length + 1 + valor.length <= colunas) {
      linha(ultima + valor.padStart(colunas - ultima.length), negrito);
      return;
    }
    if (ultima) linha(ultima, negrito);
    partir(valor).forEach((l) => linha(l.padStart(colunas), negrito));
  };
  const separador = () => linha("-".repeat(colunas));

  centralizado(c.estabelecimento, true);
  c.dadosDoEstabelecimento.forEach((dado) => centralizado(dado));
  separador();
  corrido(c.titulo, true);
  c.dados.forEach((dado) => corrido(dado));
  separador();
  for (const item of c.itens) {
    corrido(item.descricao);
    const quantidade = `${item.quantidade} x`;
    par(item.unitario === undefined ? quantidade : `${quantidade} ${item.unitario}`, item.total);
  }
  separador();
  c.totais.forEach((t) => par(t.rotulo, t.valor, t.destaque));
  separador();
  c.notas.forEach((nota) => corrido(nota));
  centralizado(c.emissao);
  centralizado(NAO_E_NOTA_FISCAL, true);

  // Sobra embaixo para o corte do papel não comer a última linha.
  return { largura, altura: y + 8 * PONTOS_POR_MM, operacoes };
}

const numero = (n: number) => String(Number(n.toFixed(2)));

/** String literal do PDF, em ASCII. */
function literal(texto: string): string {
  let saida = "";
  for (const c of texto) {
    const byte = byteDe(c)!;
    if (c === "(" || c === ")" || c === "\\") saida += `\\${c}`;
    else saida += byte < 127 ? c : `\\${byte.toString(8).padStart(3, "0")}`;
  }
  return `(${saida})`;
}

function desenhar(operacao: Operacao, alturaDaPagina: number): string {
  const x = numero(operacao.x);
  const y = alturaDaPagina - operacao.y;
  if (operacao.tipo === "texto") {
    const fonte = operacao.negrito ? "/F2" : "/F1";
    return `BT ${fonte} ${numero(operacao.tamanho)} Tf ${numero(operacao.cinza)} g ${x} ${numero(y)} Td ${literal(operacao.texto)} Tj ET`;
  }
  if (operacao.tipo === "traco")
    return `${numero(operacao.cinza)} G 0.6 w ${x} ${numero(y)} m ${numero(operacao.x + operacao.largura)} ${numero(y)} l S`;
  return `0.92 g ${x} ${numero(y - operacao.altura)} ${numero(operacao.largura)} ${numero(operacao.altura)} re f`;
}

function montarArquivo(paginas: Pagina[], titulo: string, fontes: [string, string]): Uint8Array {
  const fonte = (nome: string) =>
    `<< /Type /Font /Subtype /Type1 /BaseFont /${nome} /Encoding /WinAnsiEncoding >>`;
  // Objetos 1 a 5 são fixos; cada página ocupa dois (a folha e o desenho dela).
  const idDaPagina = (indice: number) => 6 + indice * 2;
  const objetos = [
    "<< /Type /Catalog /Pages 2 0 R /Lang (pt-BR) /ViewerPreferences << /DisplayDocTitle true >> >>",
    `<< /Type /Pages /Kids [${paginas.map((_, i) => `${idDaPagina(i)} 0 R`).join(" ")}] /Count ${paginas.length} >>`,
    fonte(fontes[0]),
    fonte(fontes[1]),
    `<< /Title ${literal(titulo)} >>`,
  ];
  paginas.forEach((pagina, indice) => {
    const desenho = pagina.operacoes.map((o) => desenhar(o, pagina.altura)).join("\n");
    objetos.push(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${numero(pagina.largura)} ${numero(pagina.altura)}] /Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> /Contents ${idDaPagina(indice) + 1} 0 R >>`,
      `<< /Length ${desenho.length} >>\nstream\n${desenho}\nendstream`,
    );
  });

  let arquivo = "%PDF-1.4\n";
  const posicoes = objetos.map((corpo, indice) => {
    const posicao = arquivo.length;
    arquivo += `${indice + 1} 0 obj\n${corpo}\nendobj\n`;
    return posicao;
  });
  const inicioDaTabela = arquivo.length;
  arquivo += `xref\n0 ${objetos.length + 1}\n0000000000 65535 f \n`;
  for (const posicao of posicoes) arquivo += `${String(posicao).padStart(10, "0")} 00000 n \n`;
  arquivo += `trailer\n<< /Size ${objetos.length + 1} /Root 1 0 R /Info 5 0 R >>\nstartxref\n${inicioDaTabela}\n%%EOF\n`;
  return new TextEncoder().encode(arquivo);
}

/** Bytes do PDF do cupom no papel escolhido. */
export function pdfDoCupom(cupom: CupomDoPdf, papel: Papel): Uint8Array {
  const limpo = limparCupom(cupom);
  if (papel === "a4")
    return montarArquivo(paginasA4(limpo), limpo.titulo, ["Helvetica", "Helvetica-Bold"]);
  return montarArquivo([paginaDaBobina(limpo, papel)], limpo.titulo, ["Courier", "Courier-Bold"]);
}
