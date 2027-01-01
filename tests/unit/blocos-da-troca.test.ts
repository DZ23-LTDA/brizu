import { describe, expect, it } from "vitest";
import {
  ELEMENTOS_POR_BLOCO,
  SELETOR_DOS_BLOCOS,
  arvoreDoDocumento,
  particionarBlocos,
  type ArvoreDosBlocos,
} from "../../src/lib/blocos-da-troca";

// Os passos da troca da Inter (E4d): a partição roda sem navegador, sobre uma
// árvore simplificada (nome, filhos, quantos elementos tem dentro, faixa na tela).

interface No {
  nome: string;
  topo: number;
  filhos: No[];
  /** quantos elementos há dentro; sem valor, conta os descendentes */
  elementos?: number;
}

const no = (nome: string, topo: number, filhos: No[] = [], elementos?: number): No => ({
  nome,
  topo,
  filhos,
  ...(elementos === undefined ? {} : { elementos }),
});
/** Um bloco no teto de um passo: não se junta a nenhum outro. */
const cheio = (nome: string, topo: number) => no(nome, topo, [], ELEMENTOS_POR_BLOCO);

const descendentes = (n: No): No[] => n.filhos.flatMap((f) => [f, ...descendentes(f)]);

function arvore(candidatos: No[]): ArvoreDosBlocos<No> {
  return {
    candidatos: () => candidatos,
    filhos: (n) => n.filhos,
    elementos: (n) => n.elementos ?? descendentes(n).length,
    contem: (n, outro) => n === outro || descendentes(n).includes(outro),
    faixa: (n) => ({ topo: n.topo, base: n.topo + 100 }),
  };
}

const passos = (candidatos: No[], feitos: No[] = [], altura = 844) =>
  particionarBlocos(arvore(candidatos), altura, feitos).map((p) => p.map((n) => n.nome));

describe("particionarBlocos", () => {
  it("a primeira tela primeiro, depois o resto na ordem do documento", () => {
    expect(
      passos([
        cheio("cabecalho", 0),
        cheio("secao-2", 1400),
        cheio("hero", 80),
        cheio("rodape", 3000),
      ]),
    ).toEqual([["cabecalho"], ["hero"], ["secao-2"], ["rodape"]]);
  });

  it("quem fica acima da janela (página rolada) também não é da primeira tela", () => {
    expect(passos([cheio("acima", -300), cheio("na-tela", 200)])).toEqual([["na-tela"], ["acima"]]);
  });

  it("quem está dentro de outro bloco não repete (um <header> de cartão vai com a seção)", () => {
    const cartao = no("cabecalho-do-cartao", 1500, [], ELEMENTOS_POR_BLOCO);
    const secao = no("secao", 1400, [cartao], ELEMENTOS_POR_BLOCO);
    expect(passos([cheio("hero", 0), secao, cartao])).toEqual([["hero"], ["secao"]]);
  });

  it("bloco com elementos demais é quebrado nos filhos, e os filhos também, se preciso", () => {
    const neto1 = cheio("neto-1", 900);
    const neto2 = cheio("neto-2", 1000);
    const filhoGrande = no("filho-grande", 900, [neto1, neto2], ELEMENTOS_POR_BLOCO + 1);
    const grande = no("grande", 900, [filhoGrande, cheio("filho-2", 1300)], 400);
    const noLimite = no("no-limite", 2000, [no("x", 2000)], ELEMENTOS_POR_BLOCO);
    expect(passos([grande, noLimite])).toEqual([
      ["neto-1"],
      ["neto-2"],
      ["filho-2"],
      ["no-limite"],
    ]);
  });

  it("blocos pequenos vizinhos vão juntos até o teto: uma lista de 200 itens não vira 200 passos", () => {
    const itens = Array.from({ length: 200 }, (_, i) => no(`item-${i}`, 1000 + i));
    const lista = no("lista", 1000, itens, 200);
    const resultado = passos([lista]);
    expect(resultado.map((p) => p.length)).toEqual([
      ELEMENTOS_POR_BLOCO,
      200 - ELEMENTOS_POR_BLOCO,
    ]);
    expect(resultado.flat()).toEqual(itens.map((i) => i.nome));
  });

  it("um passo não mistura a primeira tela com o resto", () => {
    expect(passos([no("hero", 0), no("baixo", 2000), no("cabecalho", 10)])).toEqual([
      ["hero", "cabecalho"],
      ["baixo"],
    ]);
  });

  it("um bloco grande sem filhos não tem como ser quebrado: vai inteiro", () => {
    expect(passos([no("folha", 0, [], ELEMENTOS_POR_BLOCO * 3)])).toEqual([["folha"]]);
  });

  it("os já feitos, e o que está dentro deles, não voltam", () => {
    const dentro = cheio("dentro", 1000);
    const feito = no("feito", 1000, [dentro, cheio("outro", 1200)], ELEMENTOS_POR_BLOCO * 2 + 2);
    expect(passos([cheio("a", 0), feito, cheio("b", 2000)], [feito])).toEqual([["a"], ["b"]]);
    expect(passos([cheio("a", 0)], [])).toEqual([["a"]]);
  });

  it("com pai(), o mesmo resultado sem um contem() por par (o custo não cresce ao quadrado)", () => {
    // 300 seções com um <header> de cartão cada, metade já feita
    const cartoes = Array.from({ length: 300 }, (_, i) => cheio(`cartao-${i}`, 900 + i * 10));
    const secoes = cartoes.map((c, i) => no(`secao-${i}`, 900 + i * 10, [c], ELEMENTOS_POR_BLOCO));
    const pais = new Map(cartoes.map((c, i) => [c, secoes[i]!] as const));
    const candidatos = [...secoes, ...cartoes];
    const feitos = secoes.slice(0, 150);
    let contem = 0;
    const base = arvore(candidatos);
    const comPai: ArvoreDosBlocos<No> = {
      ...base,
      contem: (n, outro) => (contem++, base.contem(n, outro)),
      pai: (n) => pais.get(n) ?? null,
    };
    const nomes = (r: No[][]) => r.map((p) => p.map((n) => n.nome));
    expect(nomes(particionarBlocos(comPai, 844, feitos))).toEqual(
      nomes(particionarBlocos(base, 844, feitos)),
    );
    expect(nomes(particionarBlocos(comPai, 844, feitos))).toHaveLength(150);
    expect(contem).toBe(0);
  });

  it("página sem blocos: nenhum passo (a Inter troca toda quando a marca sai)", () => {
    expect(passos([])).toEqual([]);
  });
});

describe("arvoreDoDocumento", () => {
  it("sem querySelectorAll (documento de teste), nenhuma árvore", () => {
    expect(arvoreDoDocumento({})).toBeNull();
  });

  it("os candidatos vêm da estrutura da página, sem nome de página", () => {
    expect(SELETOR_DOS_BLOCOS).toBe("body header, main > *, body footer");
    const pedidos: string[] = [];
    const a = arvoreDoDocumento({
      querySelectorAll: ((s: string) => {
        pedidos.push(s);
        return [] as unknown as NodeListOf<Element>;
      }) as Document["querySelectorAll"],
    });
    expect(a?.candidatos()).toEqual([]);
    expect(pedidos).toEqual([SELETOR_DOS_BLOCOS]);
  });
});
