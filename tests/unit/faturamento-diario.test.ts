import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { faturamentoPorDia } from "@/lib/financeiro/faturamento-diario";
import { instanteNaLoja } from "@/lib/shop-clock";

/* Início do painel (F14a, F14b, F27). */
describe("faturamento por dia (F14b)", () => {
  const em = (dia: string, hora: string) =>
    instanteNaLoja(dia, hora, "America/Sao_Paulo").toISOString();

  it("agrupa pelo dia da loja, não pelo dia UTC", () => {
    // 22:30 em Brasília já é o dia seguinte em UTC
    const r = faturamentoPorDia(
      [{ starts_at: em("2026-12-08", "22:30"), price: 80, status: "completed" }],
      "2026-12-07",
      "2026-12-09",
      "America/Sao_Paulo",
    );
    expect(r).toEqual([
      { date: "2026-12-07", amount: 0 },
      { date: "2026-12-08", amount: 80 },
      { date: "2026-12-09", amount: 0 },
    ]);
  });

  it("loja de Manaus: 23:30 de lá é do mesmo dia (em Brasília já é o seguinte)", () => {
    const r = faturamentoPorDia(
      [{ starts_at: "2026-12-09T03:30:00.000Z", price: 80, status: "completed" }],
      "2026-12-08",
      "2026-12-09",
      "America/Manaus",
    );
    expect(r).toEqual([
      { date: "2026-12-08", amount: 80 },
      { date: "2026-12-09", amount: 0 },
    ]);
  });

  it("só soma finalizados e ignora o que está fora do período", () => {
    const r = faturamentoPorDia(
      [
        { starts_at: em("2026-12-08", "10:00"), price: "50", status: "completed" },
        { starts_at: em("2026-12-08", "11:00"), price: 70, status: "no_show" },
        { starts_at: em("2026-12-08", "12:00"), price: 30, status: "canceled" },
        { starts_at: em("2026-12-01", "12:00"), price: 99, status: "completed" },
        { starts_at: em("2026-12-08", "13:00"), price: null, status: "completed" },
      ],
      "2026-12-08",
      "2026-12-08",
      "America/Sao_Paulo",
    );
    expect(r).toEqual([{ date: "2026-12-08", amount: 50 }]);
  });

  it("devolve todos os dias do período, inclusive na virada do mês", () => {
    const r = faturamentoPorDia([], "2026-11-29", "2026-12-02", "America/Sao_Paulo");
    expect(r.map((d) => d.date)).toEqual(["2026-11-29", "2026-11-30", "2026-12-01", "2026-12-02"]);
  });
});

describe("Início: seletor de período e saúde das integrações (F14a, F27)", () => {
  const fonte = readFileSync(
    join(__dirname, "..", "..", "src/routes/_authenticated/admin/index.tsx"),
    "utf8",
  );

  // o comportamento do seletor está em tests/dom/seletor-de-periodo.test.tsx;
  // aqui só a ligação dele com o estado e com o card do sinal
  it("o seletor muda o período, que vale para o gráfico e para o sinal", () => {
    expect(fonte).toContain("<SeletorDePeriodo valor={period} onMudar={setPeriod} />");
    expect(fonte).toContain("dias={period}");
    // números (taxa de faltas e gráfico) presos ao período que os carregou
    expect(fonte).toContain("statsCarregados.periodo === period");
    expect(fonte).toMatch(/lendo \? "\.\.\."/);
  });

  it("o período usa a leitura por cursor fechada em agora (testada em inicio-periodo.test.ts)", () => {
    // e com as opções da pessoa: o preço do período só para a gestão (R59 item 11)
    expect(fonte).toContain("lerAtendimentosDoPeriodo(shop.id, periodStart, now, undefined, {");
    expect(fonte).toContain("comValores: veFaturamento,");
    expect(fonte).toMatch(/janelaDoPeriodo\(\s*period,\s*shop\.timezone,\s*now,?\s*\)/);
    expect(fonte).not.toContain('a.starts_at.split("T")');
  });

  it("a situação de cada integração vai em selo com texto, sem só a bolinha", () => {
    for (const t of ["Conectado", "Instável", "Erro", "Ação necessária", "Não configurado"]) {
      expect(fonte).toContain(`texto: "${t}"`);
    }
    expect(fonte).not.toMatch(/"h-2 w-2 rounded-full"/);
  });
});
