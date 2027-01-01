/**
 * A conta do contraste do indicador de foco (tests/e2e/support/contraste-do-foco.ts): sem
 * navegador. Vetores conhecidos do WCAG (preto sobre branco = 21:1) e casos de cada forma de
 * indicador. O limite de 3:1 NÃO se afrouxa: um caso a 2,9:1 reprova.
 */
import { describe, expect, it } from "vitest";

import {
  avaliarFoco,
  comporSobre,
  CONTRASTE_MINIMO,
  ESPESSURA_MINIMA_PX,
  indicadoresDe,
  razaoDeContraste,
  type MedidaDoFoco,
  type Rgba,
} from "../e2e/support/contraste-do-foco";

const BRANCO: Rgba = [255, 255, 255, 1];
const PRETO: Rgba = [0, 0, 0, 1];
const SEM: MedidaDoFoco["outline"] = {
  estilo: "none",
  largura: 0,
  deslocamento: 0,
  cor: [0, 0, 0, 0],
};

const medida = (parcial: Partial<MedidaDoFoco>): MedidaDoFoco => ({
  alvo: "button 'Salvar'",
  outline: SEM,
  sombras: [],
  fundoAoRedor: BRANCO,
  fundoDoElemento: BRANCO,
  ...parcial,
});

describe("razão de contraste", () => {
  it("vetores conhecidos", () => {
    expect(razaoDeContraste([0, 0, 0], [255, 255, 255])).toBeCloseTo(21, 5);
    expect(razaoDeContraste([255, 255, 255], [255, 255, 255])).toBeCloseTo(1, 5);
    // cinza #767676 sobre branco é o clássico 4,54:1
    expect(razaoDeContraste([118, 118, 118], [255, 255, 255])).toBeCloseTo(4.54, 2);
  });

  it("é simétrica", () => {
    const a = razaoDeContraste([30, 80, 200], [250, 250, 240]);
    expect(razaoDeContraste([250, 250, 240], [30, 80, 200])).toBeCloseTo(a, 10);
  });

  it("alfa compõe sobre o fundo", () => {
    expect(comporSobre([0, 0, 0, 0.5], [255, 255, 255, 1])).toEqual([128, 128, 128]);
    expect(comporSobre([10, 20, 30, 1], [255, 255, 255, 1])).toEqual([10, 20, 30]);
    expect(comporSobre([10, 20, 30, 0], [200, 100, 50, 1])).toEqual([200, 100, 50]);
  });
});

describe("avaliar o indicador de foco", () => {
  it("sem contorno e sem anel: reprova e diz por quê", () => {
    const r = avaliarFoco(medida({}));
    expect(r.ok).toBe(false);
    expect(r.motivo).toMatch(/nenhum indicador/);
  });

  it("contorno de 2px escuro sobre claro: passa", () => {
    const r = avaliarFoco(
      medida({ outline: { estilo: "solid", largura: 2, deslocamento: 2, cor: PRETO } }),
    );
    expect(r.ok).toBe(true);
    expect(r.melhor?.tipo).toBe("outline");
    expect(r.melhor?.contraste).toBeCloseTo(21, 3);
  });

  it("contorno de 1px reprova pela espessura, mesmo com contraste alto", () => {
    const r = avaliarFoco(
      medida({ outline: { estilo: "solid", largura: 1, deslocamento: 0, cor: PRETO } }),
    );
    expect(r.ok).toBe(false);
    expect(r.motivo).toMatch(/espessura 1px/);
    expect(ESPESSURA_MINIMA_PX).toBe(2);
  });

  it("contraste abaixo de 3:1 reprova: o limite não se afrouxa", () => {
    // cinza #a0a0a0 sobre branco: ~2,6:1 (o #959595 dá 2,996:1: também reprova, sem arredondar)
    const cinza: Rgba = [160, 160, 160, 1];
    const r = avaliarFoco(
      medida({ outline: { estilo: "solid", largura: 3, deslocamento: 0, cor: cinza } }),
    );
    expect(r.melhor?.contraste).toBeLessThan(CONTRASTE_MINIMO);
    expect(r.ok).toBe(false);
    expect(r.motivo).toMatch(/contraste 2\.\d\d:1/);
    // 2,996:1 (o #959595) reprova: não se arredonda para 3
    const quaseTres = avaliarFoco(
      medida({
        outline: { estilo: "solid", largura: 3, deslocamento: 0, cor: [149, 149, 149, 1] },
      }),
    );
    expect(quaseTres.melhor?.contraste).toBeGreaterThan(2.99);
    expect(quaseTres.ok).toBe(false);
    // e o limite é mesmo 3
    expect(CONTRASTE_MINIMO).toBe(3);
  });

  it("anel (box-shadow sem desfoque) de 2px conta; sombra só de desfoque, não", () => {
    const azul: Rgba = [30, 64, 175, 1];
    const anel = medida({
      sombras: [{ cor: azul, espalhamento: 2, desfoque: 0, interna: false }],
    });
    expect(avaliarFoco(anel).ok).toBe(true);
    const profundidade = medida({
      sombras: [{ cor: [0, 0, 0, 0.3], espalhamento: 0, desfoque: 8, interna: false }],
    });
    expect(indicadoresDe(profundidade)).toEqual([]);
    expect(avaliarFoco(profundidade).ok).toBe(false);
  });

  it("o anel por FORA mede contra o fundo ao redor; por DENTRO, contra o fundo do elemento", () => {
    const claro: Rgba = [240, 240, 240, 1];
    const escuro: Rgba = [20, 20, 20, 1];
    const fora = medida({
      fundoAoRedor: claro,
      fundoDoElemento: escuro,
      sombras: [{ cor: [255, 255, 255, 1], espalhamento: 2, desfoque: 0, interna: false }],
    });
    // branco sobre #f0f0f0 (fundo ao redor): quase 1:1, reprova
    expect(avaliarFoco(fora).ok).toBe(false);
    const dentro = medida({
      fundoAoRedor: claro,
      fundoDoElemento: escuro,
      sombras: [{ cor: [255, 255, 255, 1], espalhamento: 2, desfoque: 0, interna: true }],
    });
    // o mesmo branco, por dentro, sobre #141414: passa
    expect(avaliarFoco(dentro).ok).toBe(true);
  });

  it("contorno com deslocamento negativo desenha por dentro (fundo do elemento)", () => {
    const m = medida({
      fundoAoRedor: [250, 250, 250, 1],
      fundoDoElemento: [20, 20, 20, 1],
      outline: { estilo: "solid", largura: 2, deslocamento: -2, cor: [255, 255, 255, 1] },
    });
    expect(avaliarFoco(m).ok).toBe(true);
  });

  it("indicador translúcido compõe sobre o fundo antes de medir", () => {
    // preto a 20% sobre branco vira #cccccc: 1,6:1
    const m = medida({
      outline: { estilo: "solid", largura: 3, deslocamento: 0, cor: [0, 0, 0, 0.2] },
    });
    expect(avaliarFoco(m).ok).toBe(false);
  });

  it("vale o melhor dos indicadores: um contorno fraco com um anel forte passa", () => {
    const m = medida({
      outline: { estilo: "solid", largura: 1, deslocamento: 0, cor: [200, 200, 200, 1] },
      sombras: [{ cor: PRETO, espalhamento: 2, desfoque: 0, interna: false }],
    });
    expect(avaliarFoco(m).ok).toBe(true);
    expect(avaliarFoco(m).melhor?.tipo).toBe("anel");
  });

  it("ring + ring-offset: conta só a faixa do anel além do deslocamento, não o espalhamento total", () => {
    const azul: Rgba = [30, 64, 175, 1];
    // Tailwind ring-2 ring-offset-2: a camada de cima é o deslocamento (cor do fundo, 2px) e a de
    // baixo é o anel com espalhamento total 4px: a faixa VISÍVEL do anel é de 2px
    const dois = medida({
      sombras: [
        { cor: BRANCO, espalhamento: 2, desfoque: 0, interna: false },
        { cor: azul, espalhamento: 4, desfoque: 0, interna: false },
      ],
    });
    const r2 = avaliarFoco(dois);
    expect(r2.ok).toBe(true);
    expect(r2.melhor?.espessura).toBe(2);
    // ring-1 ring-offset-2: o espalhamento total (3px) passaria, mas o anel visível tem 1px: reprova
    const um = medida({
      sombras: [
        { cor: BRANCO, espalhamento: 2, desfoque: 0, interna: false },
        { cor: azul, espalhamento: 3, desfoque: 0, interna: false },
      ],
    });
    const r1 = avaliarFoco(um);
    expect(r1.ok).toBe(false);
    expect(r1.melhor?.espessura).toBe(1);
    expect(r1.motivo).toMatch(/espessura 1px/);
  });

  it("a faixa de deslocamento com a cor do fundo nunca vale como indicador", () => {
    const so = medida({
      sombras: [{ cor: BRANCO, espalhamento: 2, desfoque: 0, interna: false }],
    });
    expect(avaliarFoco(so).ok).toBe(false);
  });

  it("outline-style none ou hidden não conta, mesmo com largura", () => {
    for (const estilo of ["none", "hidden"]) {
      const m = medida({ outline: { estilo, largura: 3, deslocamento: 0, cor: PRETO } });
      expect(indicadoresDe(m)).toEqual([]);
    }
  });
});
