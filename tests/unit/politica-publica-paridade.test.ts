import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  COLUNAS_DA_POLITICA,
  duracaoPorExtenso,
  linhasDaPolitica,
  percentualDoCancelamento,
  politicaDaLinha,
  type PoliticaPublica,
} from "@/lib/loja/politica-publica";

/**
 * Paridade com o cancelamento. A tabela de casos mora em
 * tests/sql/politica-publica-paridade.sql e roda lá contra
 * public.politica_de_cancelamento_do_agendamento (banco de verdade); aqui as MESMAS
 * linhas conferem a transcrição em TypeScript e o texto mostrado ao cliente. Mudar a
 * regra num lado só derruba um dos dois testes.
 */
const sql = readFileSync("tests/sql/politica-publica-paridade.sql", "utf8");
const corpo = sql.slice(sql.indexOf("-- PARIDADE:INICIO"), sql.indexOf("-- PARIDADE:FIM"));
const casos = [...corpo.matchAll(/^\s*\((\d+), (\d+), (\d+), (\d+), (\d+), (\d+)\),?$/gm)].map(
  (m) => {
    const [g, p, pp, nf, h, esperado] = m.slice(1).map(Number) as [
      number,
      number,
      number,
      number,
      number,
      number,
    ];
    return {
      politica: {
        janelaGratuitaHoras: g,
        janelaParcialHoras: p,
        percentualParcial: pp,
        percentualFalta: nf,
      } satisfies PoliticaPublica,
      h,
      esperado,
    };
  },
);

describe("paridade da política com o cancelamento", () => {
  it("a tabela do teste de banco foi lida inteira", () => {
    expect(casos.length).toBeGreaterThan(500);
  });

  it("a transcrição em TypeScript dá o mesmo percentual que o banco em cada linha", () => {
    for (const c of casos) {
      expect(percentualDoCancelamento(c.politica, c.h)).toBe(c.esperado);
    }
  });

  it("o texto nunca promete sem custo onde o banco cobra, nem cobrança onde o banco isenta", () => {
    for (const c of casos) {
      const texto = linhasDaPolitica(c.politica).join(" | ");
      const sem = /sem custo/.test(texto)
        ? /Cancele até (\d+) (hora|horas|dia|dias) antes/.exec(texto)
        : null;
      if (sem) {
        const n = Number(sem[1]) * (sem[2]!.startsWith("dia") ? 24 : 1);
        // do limite do "sem custo" em diante, o banco não cobra nada
        for (const h of [n, n + 1, n + 100])
          expect(percentualDoCancelamento(c.politica, h)).toBe(0);
        // e logo antes dele (quando há cobrança), o banco cobra
        if (n > 0 && /cobra/.test(texto)) {
          expect(percentualDoCancelamento(c.politica, n - 1)).toBeGreaterThan(0);
        }
      }
      // o percentual de falta citado é o que o banco cobra abaixo do piso
      const falta =
        /Com menos de (\d+) (hora|horas|dia|dias), ou se faltar sem avisar, o estabelecimento cobra (\d+)%/.exec(
          texto,
        );
      if (falta) {
        const limite = Number(falta[1]) * (falta[2]!.startsWith("dia") ? 24 : 1);
        expect(percentualDoCancelamento(c.politica, limite - 1)).toBe(Number(falta[3]));
      }
    }
  });

  it("os quatro números vêm de uma só fonte: as colunas lidas são as da tabela e do SQL", () => {
    const colunas = COLUNAS_DA_POLITICA.split(",").map((c) => c.trim());
    expect(colunas).toEqual([
      "free_window_hours",
      "partial_window_hours",
      "partial_percent",
      "no_show_percent",
      "enabled",
    ]);
    // o teste de banco lê essas mesmas colunas de verdade
    for (const c of colunas) expect(sql).toContain(c);
    // a linha vira os quatro números, nada mais
    expect(
      politicaDaLinha({
        free_window_hours: 24,
        partial_window_hours: 2,
        partial_percent: 50,
        no_show_percent: 100,
        enabled: true,
      }),
    ).toEqual({
      janelaGratuitaHoras: 24,
      janelaParcialHoras: 2,
      percentualParcial: 50,
      percentualFalta: 100,
    });
    expect(
      politicaDaLinha({
        free_window_hours: 24,
        partial_window_hours: 2,
        partial_percent: 50,
        no_show_percent: 100,
        enabled: false,
      }),
    ).toBeNull();
    expect(politicaDaLinha(null)).toBeNull();
  });

  it("a duração por extenso fecha com as horas (nada se perde na conversão)", () => {
    for (const h of [1, 2, 6, 12, 24, 48, 72, 36]) {
      const t = duracaoPorExtenso(h);
      const n = Number(/^\d+/.exec(t)![0]);
      expect(t.includes("dia") ? n * 24 : n).toBe(h);
    }
  });
});
