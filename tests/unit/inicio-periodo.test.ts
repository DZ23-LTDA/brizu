import { describe, expect, it } from "vitest";

import { janelaDoPeriodo, lerAtendimentosDoPeriodo, taxaDeFaltas } from "@/lib/loja/inicio-periodo";
import { instanteNaLoja } from "@/lib/shop-clock";

/*
 * Início do painel: um teste por defeito corrigido (paginação e fim em agora;
 * o do dia da loja está em faturamento-diario.test.ts). O cliente falso imita
 * o PostgREST: aplica os filtros de data e o cursor, e corta cada resposta em
 * 1000 linhas, como PGRST_DB_MAX_ROWS.
 */
type Linha = { id: string; starts_at: string; price: number; status: string };

const TETO_DO_SERVIDOR = 1000;

function clienteFalso(linhas: Linha[], falharNaPagina?: number) {
  const ordenadas = [...linhas].sort((a, b) =>
    a.starts_at === b.starts_at ? a.id.localeCompare(b.id) : a.starts_at.localeCompare(b.starts_at),
  );
  let paginas = 0;
  const cliente = {
    from() {
      let desde = "";
      let ate = "￿";
      let depoisDe: { starts_at: string; id: string } | null = null;
      const q = {
        select: () => q,
        eq: () => q,
        gte(coluna: string, valor: string) {
          if (coluna === "starts_at" && !depoisDe && valor > desde) desde = valor;
          return q;
        },
        lte(coluna: string, valor: string) {
          if (coluna === "starts_at") ate = valor;
          return q;
        },
        or(filtro: string) {
          const m = /and\(starts_at\.eq\."([^"]+)",id\.gt\.([^)]+)\)/.exec(filtro);
          if (m) depoisDe = { starts_at: m[1], id: m[2] };
          return q;
        },
        order: () => q,
        limit(tamanho: number) {
          paginas += 1;
          if (falharNaPagina === paginas) {
            return Promise.resolve({ data: null, error: { message: "falhou" } });
          }
          const cursor = depoisDe;
          const data = ordenadas
            .filter((l) => l.starts_at >= desde && l.starts_at <= ate)
            .filter(
              (l) =>
                !cursor ||
                l.starts_at > cursor.starts_at ||
                (l.starts_at === cursor.starts_at && l.id > cursor.id),
            )
            .slice(0, Math.min(tamanho, TETO_DO_SERVIDOR));
          return Promise.resolve({ data, error: null });
        },
      };
      return q;
    },
  };
  return cliente as never;
}

const desde = new Date("2026-09-10T03:00:00.000Z");
const agora = new Date("2026-12-09T15:00:00.000Z");

function linhasDoPassado(n: number): Linha[] {
  return Array.from({ length: n }, (_, i) => ({
    id: String(i).padStart(6, "0"),
    starts_at: new Date(desde.getTime() + i * 60_000).toISOString(),
    price: 50,
    status: i % 2 === 0 ? "completed" : "no_show",
  }));
}

describe("período do Início: lê tudo por cursor (defeito 1)", () => {
  it("90 dias com 2500 atendimentos voltam inteiros, mesmo com o servidor cortando em 1000", async () => {
    const lidas = await lerAtendimentosDoPeriodo(
      "loja",
      desde,
      agora,
      clienteFalso(linhasDoPassado(2500)),
    );
    expect(lidas).toHaveLength(2500);
    expect(new Set(lidas.map((l) => l.id)).size).toBe(2500);
  });

  it("uma página que falha vira erro, nunca lista cortada", async () => {
    await expect(
      lerAtendimentosDoPeriodo("loja", desde, agora, clienteFalso(linhasDoPassado(2500), 2)),
    ).rejects.toThrow("Erro ao carregar histórico");
  });
});

describe("período do Início: termina em agora (defeito 3)", () => {
  it("agendamentos futuros não entram e não diluem a taxa de faltas", async () => {
    const passado = linhasDoPassado(10); // 5 finalizados, 5 faltas
    const futuro: Linha[] = Array.from({ length: 10 }, (_, i) => ({
      id: `f${i}`,
      starts_at: new Date(agora.getTime() + (i + 1) * 3_600_000).toISOString(),
      price: 50,
      status: "confirmed",
    }));
    const lidas = await lerAtendimentosDoPeriodo(
      "loja",
      desde,
      agora,
      clienteFalso([...passado, ...futuro]),
    );
    expect(lidas).toHaveLength(10);
    expect(taxaDeFaltas(lidas)).toBe(50);
  });

  it("a janela de 7 dias tem 7 datas da loja e fecha em agora (Sinal e faltas usa a mesma)", () => {
    // 01:30 UTC de 10/12 ainda é 09/12 em Brasília
    const agoraNaVirada = new Date("2026-12-10T01:30:00.000Z");
    const j = janelaDoPeriodo(7, "America/Sao_Paulo", agoraNaVirada);
    expect(j.hoje).toBe("2026-12-09");
    expect(j.primeiroDia).toBe("2026-12-03");
    expect(j.desde.toISOString()).toBe(
      instanteNaLoja("2026-12-03", "00:00", "America/Sao_Paulo").toISOString(),
    );
    expect(j.ate).toBe(agoraNaVirada);
    // 03:30 UTC de 10/12: em Manaus ainda é 09/12, e o dia de lá começa às 04:00 UTC
    const manaus = janelaDoPeriodo(7, "America/Manaus", new Date("2026-12-10T03:30:00.000Z"));
    expect(manaus.hoje).toBe("2026-12-09");
    expect(manaus.desde.toISOString()).toBe("2026-12-03T04:00:00.000Z");
  });

  it("falta é sobre quem devia ter vindo: cancelado, pendente e confirmado não diluem", () => {
    const linhas = ["completed", "completed", "completed", "no_show", "canceled", "pending"]
      .concat("confirmed")
      .map((status) => ({ status }));
    expect(taxaDeFaltas(linhas)).toBe(25);
    expect(taxaDeFaltas([{ status: "canceled" }])).toBe(0);
  });

  it("taxa de faltas sem atendimento é 0, não NaN", () => {
    expect(taxaDeFaltas([])).toBe(0);
  });
});

describe("período do Início: o preço só sai para a gestão (R24, R59 item 11)", () => {
  // o cliente falso guarda as colunas pedidas e devolve a linha COM preço, como se o
  // servidor mandasse: a função não pode deixar o valor passar sem `comValores`
  function clienteQueAnota(colunas: string[]) {
    const linha = { id: "a1", starts_at: desde.toISOString(), price: 80, status: "completed" };
    let paginas = 0;
    const q = {
      select(c: string) {
        colunas.push(c);
        return q;
      },
      eq: () => q,
      gte: () => q,
      lte: () => q,
      or: () => q,
      order: () => q,
      // a linha na 1ª página e a vazia depois: a leitura paginada só termina na vazia
      limit: () => Promise.resolve({ data: paginas++ === 0 ? [linha] : [], error: null }),
    };
    return { from: () => q } as never;
  }

  it("sem opção (padrão), não pede o preço nem o devolve", async () => {
    const colunas: string[] = [];
    const lidas = await lerAtendimentosDoPeriodo("loja", desde, agora, clienteQueAnota(colunas));
    expect([...new Set(colunas)]).toEqual(["id, starts_at, status"]);
    expect(lidas.map((l) => l.price)).toEqual([null]);
  });

  it("comValores: false (recepção) não pede o preço nem o devolve", async () => {
    const colunas: string[] = [];
    const lidas = await lerAtendimentosDoPeriodo("loja", desde, agora, clienteQueAnota(colunas), {
      comValores: false,
    });
    expect([...new Set(colunas)]).toEqual(["id, starts_at, status"]);
    expect(lidas.map((l) => l.price)).toEqual([null]);
  });

  it("comValores: true (gestão) pede e devolve o preço", async () => {
    const colunas: string[] = [];
    const lidas = await lerAtendimentosDoPeriodo("loja", desde, agora, clienteQueAnota(colunas), {
      comValores: true,
    });
    expect([...new Set(colunas)]).toEqual(["id, starts_at, price, status"]);
    expect(lidas.map((l) => l.price)).toEqual([80]);
  });
});
