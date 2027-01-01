import { describe, expect, it } from "vitest";

import {
  contarEventos,
  lerAtendimentosDoCrescimento,
  lerNotasDoPeriodo,
} from "@/lib/loja/leituras-do-crescimento";

/*
 * Consultor de crescimento: nenhuma leitura pode parar em 1.000 linhas. O cliente falso imita o
 * PostgREST: aplica o filtro de data e o cursor, corta cada resposta em 1.000 e conta de verdade.
 */
const TETO_DO_SERVIDOR = 1000;
type Linha = Record<string, unknown> & { id: string };

function clienteFalso(tabelas: Record<string, Linha[]>, opcoes: { falharNaPagina?: number } = {}) {
  let paginas = 0;
  return {
    from(tabela: string) {
      const base = tabelas[tabela] ?? [];
      let desde = "";
      let cursor: { campo: string; valor: string; id: string } | null = null;
      const igual: Array<[string, unknown]> = [];
      let contagem = false;
      const filtradas = () =>
        base
          .filter((l) => igual.every(([c, v]) => l[c] === v))
          .filter((l) => {
            const quando = String(l.starts_at ?? l.created_at);
            return quando >= desde;
          })
          .sort((a, b) => {
            const qa = String(a.starts_at ?? a.created_at);
            const qb = String(b.starts_at ?? b.created_at);
            return qa === qb ? a.id.localeCompare(b.id) : qa.localeCompare(qb);
          });
      const q: Record<string, unknown> = {
        select: (_c: string, o?: { count?: string; head?: boolean }) => {
          contagem = !!o?.head;
          return q;
        },
        eq: (c: string, v: unknown) => {
          if (c !== "shop_id") igual.push([c, v]);
          return q;
        },
        gte: (_c: string, v: string) => {
          desde = v;
          return q;
        },
        or: (filtro: string) => {
          const m = /and\((\w+)\.eq\."([^"]+)",id\.gt\.([^)]+)\)/.exec(filtro);
          if (m) cursor = { campo: m[1]!, valor: m[2]!, id: m[3]! };
          return q;
        },
        order: () => q,
        limit: (n: number) => {
          paginas += 1;
          if (opcoes.falharNaPagina === paginas) {
            return Promise.resolve({ data: null, error: { message: "falhou" } });
          }
          const c = cursor;
          const dados = filtradas()
            .filter(
              (l) =>
                !c ||
                String(l[c.campo]) > c.valor ||
                (String(l[c.campo]) === c.valor && l.id > c.id),
            )
            .slice(0, Math.min(n, TETO_DO_SERVIDOR));
          return Promise.resolve({ data: dados, error: null });
        },
        then: (ok: (r: unknown) => unknown) =>
          ok(contagem ? { count: filtradas().length, error: null } : { data: [], error: null }),
      };
      return q;
    },
  } as never;
}

const desde = "2026-10-01T00:00:00.000Z";
const minuto = (i: number) => new Date(Date.parse(desde) + i * 60_000).toISOString();

describe("Consultor de crescimento: leituras sem corte em 1.000", () => {
  it("lê TODOS os atendimentos (2.500), com o último incluído, e sem repetir nenhum", async () => {
    const linhas = Array.from({ length: 2500 }, (_, i) => ({
      id: `a${String(i).padStart(5, "0")}`,
      status: "completed",
      price: 10,
      starts_at: minuto(i),
      ends_at: null,
      professional_id: null,
      service_id: null,
      client_id: null,
    }));
    const lidas = await lerAtendimentosDoCrescimento(
      "loja",
      desde,
      clienteFalso({ appointments: linhas }),
    );
    expect(lidas).toHaveLength(2500);
    expect(new Set(lidas.map((l) => l.id)).size).toBe(2500);
    expect(lidas.at(-1)!.id).toBe("a02499");
    // a soma que a tela faz fecha com o total real (antes parava em 1.000)
    expect(lidas.reduce((s, l) => s + Number(l.price), 0)).toBe(25_000);
  });

  it("uma página que falha no meio lança: nunca devolve uma lista cortada", async () => {
    const linhas = Array.from({ length: 2500 }, (_, i) => ({
      id: `a${String(i).padStart(5, "0")}`,
      status: "completed",
      price: 10,
      starts_at: minuto(i),
    }));
    await expect(
      lerAtendimentosDoCrescimento(
        "loja",
        desde,
        clienteFalso({ appointments: linhas }, { falharNaPagina: 2 }),
      ),
    ).rejects.toThrow("Erro ao carregar os atendimentos");
  });

  it("notas: todas as avaliações do período (1.200), não as 1.000 primeiras", async () => {
    const notas = Array.from({ length: 1200 }, (_, i) => ({
      id: `n${String(i).padStart(5, "0")}`,
      created_at: minuto(i),
      rating: i < 1000 ? 1 : 5,
    }));
    const lidas = await lerNotasDoPeriodo("loja", desde, clienteFalso({ shop_reviews: notas }));
    expect(lidas).toHaveLength(1200);
    // a média verdadeira, com as 200 notas 5 que ficavam de fora
    expect(lidas.reduce((s, n) => s + n.rating, 0) / lidas.length).toBeCloseTo(1.6667, 3);
  });

  it("eventos: contagem de verdade no banco, não o tamanho de uma lista de até 1.000", async () => {
    const eventos = Array.from({ length: 3000 }, (_, i) => ({
      id: `e${String(i).padStart(5, "0")}`,
      created_at: minuto(i),
      event_type: i % 3 === 0 ? "booking_completed" : "shop_view",
    }));
    const cliente = clienteFalso({ marketplace_analytics: eventos });
    expect(await contarEventos("loja", desde, "shop_view", cliente)).toBe(2000);
    expect(await contarEventos("loja", desde, "booking_completed", cliente)).toBe(1000);
    expect(await contarEventos("loja", desde, "whatsapp_click", cliente)).toBe(0);
  });

  it("erro de contagem lança (nunca vira zero)", async () => {
    const quebrado = {
      from: () => ({
        select: () => ({
          eq: () => ({
            eq: () => ({
              gte: () => Promise.resolve({ count: null, error: { message: "x" } }),
            }),
          }),
        }),
      }),
    } as never;
    await expect(contarEventos("loja", desde, "shop_view", quebrado)).rejects.toThrow(
      "Erro ao contar os eventos",
    );
  });
});

describe("empate no horário: o desempate por id não perde nem repete linha", () => {
  it("2.100 atendimentos com o MESMO horário em blocos de 700 são lidos uma vez cada", async () => {
    const linhas = Array.from({ length: 2100 }, (_, i) => ({
      id: `a${String(i).padStart(5, "0")}`,
      status: "completed",
      price: 1,
      starts_at: minuto(Math.floor(i / 700)),
    }));
    const lidas = await lerAtendimentosDoCrescimento(
      "loja",
      desde,
      clienteFalso({ appointments: linhas }),
    );
    expect(lidas).toHaveLength(2100);
    expect(new Set(lidas.map((l) => l.id)).size).toBe(2100);
  });
});
