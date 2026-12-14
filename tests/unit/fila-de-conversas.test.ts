import { beforeEach, describe, expect, it, vi } from "vitest";

type Linha = { id: string; last_message_at: string | null };
const banco = vi.hoisted(() => ({
  paginas: [] as Array<Array<{ id: string; last_message_at: string | null }>>,
  pedidos: [] as Array<{ limite: number; cursor: string | null; filtro: string[] | null }>,
}));

vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    from: () => {
      let cursor: string | null = null;
      let filtro: string[] | null = null;
      const q: Record<string, unknown> = {};
      for (const m of ["select", "eq", "in", "order"]) q[m] = () => q;
      q.or = (f: string) => {
        cursor = f;
        return q;
      };
      q.filter = (...f: string[]) => {
        filtro = f;
        return q;
      };
      q.limit = (limite: number) => {
        banco.pedidos.push({ limite, cursor, filtro });
        return Promise.resolve({
          data: (banco.paginas[banco.pedidos.length - 1] ?? []).slice(0, limite),
          error: null,
        });
      };
      return q;
    },
  },
}));

import { depoisDe, lerFilaDeConversas } from "@/lib/fila-de-conversas";

const linhas = (de: number, quantas: number): Linha[] =>
  Array.from({ length: quantas }, (_, i) => ({
    id: `c${de + i}`,
    last_message_at: "2026-12-14T10:00:00+00:00",
  }));

beforeEach(() => {
  banco.paginas = [];
  banco.pedidos = [];
});

describe("fila de conversas", () => {
  it("pede uma além da janela e diz se há mais", async () => {
    banco.paginas = [linhas(0, 201)];
    const lido = await lerFilaDeConversas("loja", 200);
    expect(lido.conversas).toHaveLength(200);
    expect(lido.mais).toBe(true);
    expect(banco.pedidos).toEqual([{ limite: 201, cursor: null, filtro: null }]);
  });

  it("página curta não é o fim (teto do servidor menor): segue até a vazia", async () => {
    banco.paginas = [linhas(0, 100), linhas(100, 100), linhas(200, 3)];
    const lido = await lerFilaDeConversas("loja", 400);
    expect([lido.conversas.length, lido.mais, banco.pedidos.length]).toEqual([203, false, 4]);
  });

  it("acima de 1000 segue pelo cursor e não repete a que se moveu entre as páginas", async () => {
    const primeira = linhas(0, 1000);
    // a c999 volta na segunda página (mudou de lugar no meio da leitura)
    banco.paginas = [primeira, [primeira[999]!, ...linhas(1000, 2)]];
    const lido = await lerFilaDeConversas("loja", 1200);
    expect(lido.conversas).toHaveLength(1002);
    expect(new Set(lido.conversas.map((c) => c.id)).size).toBe(1002);
    expect(banco.pedidos[1]).toMatchObject({ limite: 201, cursor: depoisDe(primeira[999]!) });
  });

  it("o cursor inclui as sem data, que vêm no fim", () => {
    expect(depoisDe({ id: "x", last_message_at: "2026-12-14T10:00:00+00:00" })).toBe(
      'last_message_at.lt."2026-12-14T10:00:00+00:00",and(last_message_at.eq."2026-12-14T10:00:00+00:00",id.lt.x),last_message_at.is.null',
    );
    expect(depoisDe({ id: "x", last_message_at: null })).toBe(
      "and(last_message_at.is.null,id.lt.x)",
    );
  });

  it("busca pelo nome do contato ou pelo telefone", async () => {
    await lerFilaDeConversas("loja", 50, "joão");
    await lerFilaDeConversas("loja", 50, "(61) 99999-0000");
    expect(banco.pedidos[0]!.filtro![0]).toBe("contact_name");
    expect(banco.pedidos[1]!.filtro).toEqual(["phone", "like", "%61999990000%"]);
  });
});
