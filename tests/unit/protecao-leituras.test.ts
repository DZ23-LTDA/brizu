import type { SupabaseClient } from "@supabase/supabase-js";
import { describe, expect, it } from "vitest";

import type { Database } from "@/integrations/supabase/types";
import { lerMetricasDeProtecao } from "@/lib/financeiro/protecao-leituras";

/*
 * Proteção de receita: a taxa de falta e os valores não podem sair de uma lista cortada em
 * 1.000 linhas, e um erro de leitura não pode virar zero. O cliente falso corta em 1.000.
 */
const TETO = 1000;
const mundoDosFiltros: Array<[string, string, string]> = [];
type Atend = { id: string; status: string };
type Evento = { id: string; created_at: string; charge_amount: number; charge_status: string };

function clienteFalso(
  atendimentos: Atend[],
  eventos: Evento[],
  falhar: "atendimentos" | "eventos" | null = null,
) {
  return {
    from(tabela: string) {
      const eq: Array<[string, unknown]> = [];
      let cursor: { created_at: string; id: string } | null = null;
      let head = false;
      const q: Record<string, unknown> = {
        select: (_c: string, o?: { head?: boolean }) => {
          head = !!o?.head;
          return q;
        },
        eq: (c: string, v: unknown) => {
          eq.push([c, v]);
          return q;
        },
        gte: (c: string, v: string) => {
          mundoDosFiltros.push([tabela, c, v]);
          return q;
        },
        or: (f: string) => {
          const m = /and\(created_at\.eq\."([^"]+)",id\.gt\.([^)]+)\)/.exec(f);
          if (m) cursor = { created_at: m[1]!, id: m[2]! };
          return q;
        },
        order: () => q,
        limit: (n: number) => {
          if (falhar === "eventos") return Promise.resolve({ data: null, error: { message: "x" } });
          const c = cursor;
          const dados = eventos
            .filter(
              (e) =>
                !c || e.created_at > c.created_at || (e.created_at === c.created_at && e.id > c.id),
            )
            .slice(0, Math.min(n, TETO));
          return Promise.resolve({ data: dados, error: null });
        },
        then: (ok: (r: unknown) => unknown) => {
          if (tabela !== "appointments" || !head) return ok({ data: [], error: null });
          if (falhar === "atendimentos") return ok({ count: null, error: { message: "x" } });
          const status = eq.find(([c]) => c === "status")?.[1];
          const n = atendimentos.filter((a) => !status || a.status === status).length;
          return ok({ count: n, error: null });
        },
      };
      return q;
    },
  } as unknown as SupabaseClient<Database>;
}

describe("Proteção de receita: números sem o corte de 1.000", () => {
  const atendimentos: Atend[] = Array.from({ length: 2400 }, (_, i) => ({
    id: String(i),
    status: i % 4 === 0 ? "no_show" : i % 4 === 1 ? "canceled" : "completed",
  }));
  const eventos: Evento[] = Array.from({ length: 1500 }, (_, i) => ({
    id: `e${String(i).padStart(5, "0")}`,
    created_at: new Date(Date.parse("2026-12-01T00:00:00Z") + i * 60_000).toISOString(),
    charge_amount: 10,
    charge_status: i % 3 === 0 ? "paid" : "pending",
  }));

  it("conta no banco (2.400 atendimentos, 600 faltas) e soma todos os 1.500 lançamentos", async () => {
    const m = await lerMetricasDeProtecao(
      clienteFalso(atendimentos, eventos),
      "loja",
      "2026-12-01T00:00:00Z",
    );
    expect(m.total).toBe(2400);
    expect(m.noShows).toBe(600);
    expect(m.completed).toBe(1200);
    expect(m.noShowRate).toBe(25);
    expect(m.showRate).toBe(50);
    // antes: 1.000 lançamentos no máximo → R$ 10.000; agora, todos
    expect(m.protectedRevenue).toBe(15_000);
    expect(m.recoveredRevenue).toBe(5_000);
  });

  it("período sem atendimento: taxas zero, sem dividir por zero", async () => {
    const m = await lerMetricasDeProtecao(clienteFalso([], []), "loja", "2026-12-01T00:00:00Z");
    expect(m).toMatchObject({ total: 0, noShowRate: 0, showRate: 0, protectedRevenue: 0 });
  });

  it("erro ao contar ou ao ler os lançamentos lança: nunca zero calado", async () => {
    await expect(
      lerMetricasDeProtecao(clienteFalso(atendimentos, eventos, "atendimentos"), "loja", "x"),
    ).rejects.toThrow("Não foi possível contar os atendimentos.");
    await expect(
      lerMetricasDeProtecao(clienteFalso(atendimentos, eventos, "eventos"), "loja", "x"),
    ).rejects.toThrow("Não foi possível ler as cobranças de falta.");
  });

  it("o período vale nas duas leituras: atendimentos por starts_at e cobranças por created_at", async () => {
    mundoDosFiltros.length = 0;
    await lerMetricasDeProtecao(clienteFalso([], []), "loja", "2026-12-01T00:00:00Z");
    expect(mundoDosFiltros).toContainEqual(["appointments", "starts_at", "2026-12-01T00:00:00Z"]);
    expect(mundoDosFiltros).toContainEqual([
      "barber_no_show_events",
      "created_at",
      "2026-12-01T00:00:00Z",
    ]);
  });
});
