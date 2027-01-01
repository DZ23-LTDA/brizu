/** Cupom da comanda em PDF (R66): arquivo válido, texto certo e nada fora da folha. */
import { describe, expect, it } from "vitest";
import { pdfDoCupom, type CupomDoPdf } from "@/lib/comum/cupom-pdf";
import { NAO_E_NOTA_FISCAL } from "@/lib/comum/nota-fiscal";
import type { Papel } from "@/lib/comum/papel-do-cupom";
import { formatCents } from "@/lib/reais";

const PAPEIS_TODOS: Papel[] = ["a4", "80", "58"];
const PONTOS_POR_MM = 72 / 25.4;
const EXTRAS_DO_WIN_ANSI: Record<number, string> = {
  0x80: "€",
  0x92: "’",
  0x96: "–",
  0x97: "—",
};

const cupom = (mudancas: Partial<CupomDoPdf> = {}): CupomDoPdf => ({
  estabelecimento: "Barbearia São João",
  dadosDoEstabelecimento: ["Razão social: João & Cia Ltda", "CNPJ: 11.222.333/0001-81"],
  titulo: "Comanda #1a2b3c4d",
  dados: ["Fechada em 28/12/2026 às 14:30", "Cliente: Conceição"],
  itens: [
    { descricao: "Corte à máquina", quantidade: 1, total: formatCents(4500) },
    {
      descricao: "Pomada modeladora",
      quantidade: 2,
      unitario: formatCents(3000),
      total: formatCents(6000),
    },
  ],
  totais: [
    { rotulo: "Desconto", valor: formatCents(-500) },
    { rotulo: "Total", valor: formatCents(10000), destaque: true },
  ],
  notas: ["Forma de pagamento: Pix"],
  emissao: "Emitido em 28/12/2026 às 14:32.",
  ...mudancas,
});

const trintaItens = Array.from({ length: 30 }, (_, i) => ({
  descricao: `Serviço número ${i + 1}`,
  quantidade: 1,
  total: formatCents(1000 + i),
}));

type Texto = { x: number; y: number; tamanho: number; texto: string };

function decodificar(literal: string): string {
  return literal.replace(/\\([0-7]{3}|.)/g, (_, escape: string) => {
    if (escape.length === 1) return escape;
    const byte = parseInt(escape, 8);
    return EXTRAS_DO_WIN_ANSI[byte] ?? String.fromCharCode(byte);
  });
}

/** Lê o arquivo como um leitor leria: tabela de referências, objetos, folhas e desenhos. */
function lerPdf(bytes: Uint8Array) {
  const arquivo = new TextDecoder("latin1").decode(bytes);
  const inicio = Number(/startxref\n(\d+)\n%%EOF\n$/.exec(arquivo)![1]);
  const cabecalho = /^xref\n0 (\d+)\n/.exec(arquivo.slice(inicio))!;
  const total = Number(cabecalho[1]);
  const entradas = arquivo.slice(inicio + cabecalho[0].length).slice(0, total * 20);
  const objetos = new Map<number, string>();
  for (let id = 1; id < total; id++) {
    const entrada = entradas.slice(id * 20, id * 20 + 20);
    expect(entrada).toMatch(/^\d{10} 00000 n \n$/);
    const posicao = Number(entrada.slice(0, 10));
    const marca = `${id} 0 obj\n`;
    expect(arquivo.slice(posicao, posicao + marca.length)).toBe(marca);
    objetos.set(id, arquivo.slice(posicao + marca.length, arquivo.indexOf("\nendobj\n", posicao)));
  }
  expect(arquivo).toContain(`/Size ${total} /Root 1 0 R`);

  const folhas = /\/Kids \[([^\]]*)\] \/Count (\d+)/.exec(objetos.get(2)!)!;
  const paginas = [...folhas[1]!.matchAll(/(\d+) 0 R/g)].map((referencia) => {
    const folha = objetos.get(Number(referencia[1]))!;
    const [, largura, altura] = /MediaBox \[0 0 ([\d.]+) ([\d.]+)\]/.exec(folha)!;
    const conteudo = objetos.get(Number(/\/Contents (\d+) 0 R/.exec(folha)![1]))!;
    const [, comprimento, desenho] = /^<< \/Length (\d+) >>\nstream\n([\s\S]*)\nendstream$/.exec(
      conteudo,
    )!;
    expect(desenho).toHaveLength(Number(comprimento));
    const textos: Texto[] = [
      ...desenho!.matchAll(
        /BT \/F[12] ([\d.]+) Tf [\d.]+ g ([-\d.]+) ([-\d.]+) Td \(((?:\\.|[^\\)])*)\) Tj ET/g,
      ),
    ].map((t) => ({
      tamanho: Number(t[1]),
      x: Number(t[2]),
      y: Number(t[3]),
      texto: decodificar(t[4]!),
    }));
    return { largura: Number(largura), altura: Number(altura), textos };
  });
  expect(paginas).toHaveLength(Number(folhas[2]));
  const textos = paginas.flatMap((p) => p.textos.map((t) => t.texto));
  return { arquivo, paginas, textos, corrido: textos.join(" ") };
}

describe.each(PAPEIS_TODOS)("cupom em PDF no papel %s", (papel) => {
  it("é um PDF com tabela de referências certa e só ASCII", () => {
    const { arquivo } = lerPdf(pdfDoCupom(cupom(), papel));
    expect(arquivo.startsWith("%PDF-1.4\n")).toBe(true);
    // eslint-disable-next-line no-control-regex
    expect(arquivo).toMatch(/^[\x00-\x7f]*$/);
  });

  it("leva os dados da comanda, com acentos, e diz que não é nota fiscal", () => {
    const { corrido } = lerPdf(pdfDoCupom(cupom(), papel));
    for (const trecho of [
      "Barbearia São João",
      "CNPJ: 11.222.333/0001-81",
      "Comanda #1a2b3c4d",
      "Cliente: Conceição",
      "Corte à máquina",
      "Pomada modeladora",
      "Forma de pagamento: Pix",
      NAO_E_NOTA_FISCAL,
    ])
      expect(corrido).toContain(trecho);
    expect(corrido).toContain(formatCents(10000));
    expect(corrido).toContain(formatCents(3000));
  });

  it("troca por ? o que a fonte não desenha e mantém o que ela desenha", () => {
    const { corrido } = lerPdf(
      pdfDoCupom(
        cupom({
          estabelecimento: "Studio 💈👨‍👩‍👧 (Ana) \\ ‘Bia’ – € 美",
          // acento decomposto, quebra de linha e sinal de menos tipográfico
          notas: ["Conceic\u0327a\u0303o\nda\tSilva \u22125"],
        }),
        papel,
      ),
    );
    expect(corrido).toContain("Studio ???? (Ana) \\");
    expect(corrido).toContain("’ – € ?");
    expect(corrido).toContain("Conceição da Silva -5");
  });

  it("continua válido com caractere fora da tabela em todos os campos", () => {
    const hostil = "x\u0081\u007f\u0000💈美\ud800()\\";
    const { arquivo } = lerPdf(
      pdfDoCupom(
        {
          estabelecimento: hostil,
          dadosDoEstabelecimento: [hostil],
          titulo: hostil,
          dados: [hostil],
          itens: [{ descricao: hostil, quantidade: 1, unitario: hostil, total: hostil }],
          totais: [{ rotulo: hostil, valor: hostil }],
          notas: [hostil],
          emissao: hostil,
        },
        papel,
      ),
    );
    // um caractere por byte: é o que mantém certas as posições da tabela de referências
    // eslint-disable-next-line no-control-regex
    expect(arquivo).toMatch(/^[\x00-\x7f]*$/);
    expect(arquivo).toContain("/Title (x??????\\(\\)\\\\)");
  });

  it("escreve valor zero e devolução", () => {
    const { textos, corrido } = lerPdf(
      pdfDoCupom(
        cupom({
          itens: [{ descricao: "Sessão do pacote", quantidade: 1, total: formatCents(0) }],
          totais: [
            { rotulo: "Total", valor: formatCents(0), destaque: true },
            { rotulo: "Devolvido em dinheiro", valor: formatCents(-4500) },
          ],
        }),
        papel,
      ),
    );
    expect(textos.some((t) => t.endsWith(formatCents(0)))).toBe(true);
    expect(corrido).toContain(formatCents(-4500));
    expect(corrido).toContain("Devolvido em");
  });

  it("quebra nome comprido, inclusive sem espaço, sem perder letra", () => {
    const palavra = "Anticonstitucionalissimamente".repeat(5);
    const { textos } = lerPdf(
      pdfDoCupom(
        cupom({ itens: [{ descricao: palavra, quantidade: 1, total: formatCents(100) }] }),
        papel,
      ),
    );
    const pedacos = textos.filter((t) => t.length > 3 && palavra.includes(t));
    expect(pedacos.length).toBeGreaterThan(1);
    expect(pedacos.join("")).toBe(palavra);
  });

  it("aceita comanda sem itens, sem notas e com textos vazios", () => {
    const vazio = cupom({
      dadosDoEstabelecimento: [],
      dados: [""],
      itens: [],
      totais: [],
      notas: [],
    });
    expect(lerPdf(pdfDoCupom(vazio, papel)).corrido).toContain(NAO_E_NOTA_FISCAL);
  });
});

describe("cupom em A4", () => {
  it("usa Helvetica numa folha de 210 x 297 mm", () => {
    const { arquivo, paginas } = lerPdf(pdfDoCupom(cupom(), "a4"));
    expect(arquivo).toContain("/BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding");
    expect(paginas).toHaveLength(1);
    expect(paginas[0]!.largura).toBeCloseTo(210 * PONTOS_POR_MM, 1);
    expect(paginas[0]!.altura).toBeCloseTo(297 * PONTOS_POR_MM, 1);
  });

  it("alinha os valores da tabela e dos totais pela direita", () => {
    const valores = [500, 11111, 123456789];
    const { paginas } = lerPdf(
      pdfDoCupom(
        cupom({
          itens: valores.map((v) => ({
            descricao: "Item",
            quantidade: 1,
            total: formatCents(v),
          })),
          totais: [{ rotulo: "Total", valor: formatCents(123457389) }],
        }),
        "a4",
      ),
    );
    // Larguras AFM da Helvetica para os caracteres de um valor em reais.
    const larguraDe = (t: Texto) =>
      ([...t.texto].reduce(
        (soma, c) => soma + (c === "R" ? 722 : /[.,\u00a0]/.test(c) ? 278 : 556),
        0,
      ) *
        t.tamanho) /
      1000;
    const fins = paginas[0]!.textos
      .filter((t) => t.texto.startsWith("R$"))
      .map((t) => t.x + larguraDe(t));
    expect(fins).toHaveLength(4);
    for (const fim of fins) expect(fim).toBeCloseTo(fins[0]!, 1);
  });

  it("pagina 30 itens repetindo o cabeçalho da tabela e numerando as folhas", () => {
    const { paginas, textos } = lerPdf(
      pdfDoCupom(cupom({ itens: [...trintaItens, ...trintaItens] }), "a4"),
    );
    expect(paginas.length).toBeGreaterThan(1);
    paginas.forEach((pagina, i) => {
      const daPagina = pagina.textos.map((t) => t.texto);
      expect(daPagina).toContain(`Página ${i + 1} de ${paginas.length}`);
      expect(daPagina).toContain(NAO_E_NOTA_FISCAL);
      for (const t of pagina.textos) {
        expect(t.y).toBeGreaterThan(15 * PONTOS_POR_MM - 5);
        expect(t.y).toBeLessThan(pagina.altura - 15 * PONTOS_POR_MM);
      }
    });
    expect(textos.filter((t) => t === "Descrição")).toHaveLength(paginas.length);
    for (const item of trintaItens)
      expect(textos.filter((t) => t === item.descricao)).toHaveLength(2);
  });

  it("não reparte entre folhas um item de poucas linhas", () => {
    const itens = Array.from({ length: 30 }, (_, i) => ({
      descricao: `inicio${i} ${"hidratação capilar ".repeat(12)}fim${i}`,
      quantidade: 1,
      total: formatCents(100),
    }));
    const { paginas } = lerPdf(pdfDoCupom(cupom({ itens }), "a4"));
    expect(paginas.length).toBeGreaterThan(1);
    const folhaDe = (marca: RegExp) =>
      paginas.findIndex((p) => p.textos.some((t) => marca.test(t.texto)));
    for (let i = 0; i < itens.length; i++)
      expect(folhaDe(new RegExp(`\\bfim${i}\\b`))).toBe(folhaDe(new RegExp(`^inicio${i} `)));
  });

  it("um nome maior que a folha continua na seguinte, com o cabeçalho e fora do rodapé", () => {
    const descricao = Array.from({ length: 1500 }, (_, i) => `p${i}`).join(" ");
    const { paginas, corrido } = lerPdf(
      pdfDoCupom(cupom({ itens: [{ descricao, quantidade: 1, total: formatCents(1) }] }), "a4"),
    );
    expect(paginas.length).toBeGreaterThan(1);
    expect(corrido).toContain("p1499");
    for (const pagina of paginas) {
      const doItem = pagina.textos.filter((t) => /^p\d+ /.test(t.texto));
      const rodape = pagina.textos.find((t) => t.texto === NAO_E_NOTA_FISCAL)!;
      for (const t of doItem) expect(t.y).toBeGreaterThan(rodape.y + 20);
      if (doItem.length) expect(pagina.textos.map((t) => t.texto)).toContain("Descrição");
    }
    // o primeiro item começa na primeira folha: ela não fica só com o cabeçalho
    expect(paginas[0]!.textos.map((t) => t.texto)).toContain(formatCents(1));
    expect(paginas[0]!.textos.some((t) => t.texto.startsWith("p0 "))).toBe(true);
  });

  it("cabeçalho, rótulo de total e notas maiores que a folha não invadem o rodapé", () => {
    const enorme = (marca: string) =>
      Array.from({ length: 900 }, (_, i) => `${marca}${i}`).join(" ");
    const { paginas, corrido } = lerPdf(
      pdfDoCupom(
        cupom({
          estabelecimento: enorme("e"),
          dados: [enorme("d")],
          totais: [{ rotulo: enorme("t"), valor: formatCents(1), destaque: true }],
          notas: [enorme("n")],
        }),
        "a4",
      ),
    );
    for (const marca of ["e899", "d899", "t899", "n899"]) expect(corrido).toContain(marca);
    for (const pagina of paginas) {
      const rodape = pagina.textos.find((t) => t.texto === NAO_E_NOTA_FISCAL)!;
      for (const t of pagina.textos.filter((t) => /^[edtn]\d+ /.test(t.texto)))
        expect(t.y).toBeGreaterThan(rodape.y + 20);
    }
  });

  it("uma palavra enorme sem espaço não trava a geração", () => {
    const descricao = "a".repeat(200_000);
    const { textos } = lerPdf(
      pdfDoCupom(cupom({ itens: [{ descricao, quantidade: 1, total: formatCents(1) }] }), "a4"),
    );
    expect(textos.filter((t) => /^a+$/.test(t)).join("")).toHaveLength(200_000);
  }, 5_000);
});

describe.each([
  ["80", 80, 72, 40],
  ["58", 58, 48, 28],
] as const)("cupom na bobina de %s mm", (papel, largura, util, colunas) => {
  it("sai numa folha contínua em Courier, que cresce com os itens", () => {
    const curto = lerPdf(pdfDoCupom(cupom(), papel));
    const longo = lerPdf(pdfDoCupom(cupom({ itens: trintaItens }), papel));
    expect(curto.arquivo).toContain("/BaseFont /Courier-Bold");
    expect(longo.paginas).toHaveLength(1);
    expect(longo.paginas[0]!.largura).toBeCloseTo(largura * PONTOS_POR_MM, 1);
    expect(longo.paginas[0]!.altura).toBeGreaterThan(curto.paginas[0]!.altura + 300);
    expect(longo.textos).toContain("Serviço número 30");
  });

  it(`não passa da área de impressão nem de ${colunas} colunas`, () => {
    const muitoLongo = "Hidratação capilar profunda com finalização especial ".repeat(3);
    const { paginas, textos } = lerPdf(
      pdfDoCupom(
        cupom({
          estabelecimento: muitoLongo,
          dados: [muitoLongo],
          itens: [
            {
              descricao: muitoLongo,
              quantidade: 120,
              unitario: formatCents(99999999999),
              total: formatCents(99999999999),
            },
          ],
          totais: [{ rotulo: muitoLongo, valor: formatCents(99999999999), destaque: true }],
        }),
        papel,
      ),
    );
    const margem = ((largura - util) / 2) * PONTOS_POR_MM;
    for (const t of paginas[0]!.textos) {
      expect(t.x).toBeGreaterThanOrEqual(margem - 0.1);
      expect(t.x + t.texto.length * t.tamanho * 0.6).toBeLessThanOrEqual(
        largura * PONTOS_POR_MM - margem + 0.1,
      );
      expect(t.y).toBeGreaterThan(0);
    }
    expect(Math.max(...textos.map((t) => t.length))).toBe(colunas);
    // cada linha de texto tem a sua altura: nenhuma é escrita sobre outra
    const alturas = paginas[0]!.textos.map((t) => t.y);
    expect(new Set(alturas).size).toBe(alturas.length);
  });
});
