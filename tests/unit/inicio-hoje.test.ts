import { describe, expect, it, vi } from "vitest";

vi.mock("@/integrations/supabase/client", () => ({ supabase: {} }));

import {
  agruparPorProfissional,
  lerAtendimentosDoDia,
  receitaConcluida,
  resumoDoDia,
  type AtendimentoDeHoje,
} from "@/lib/loja/inicio-hoje";

const linha = (extra: Partial<AtendimentoDeHoje> = {}): AtendimentoDeHoje => ({
  id: "1",
  starts_at: "2026-12-14T12:00:00Z",
  status: "confirmed",
  checked_in_at: null,
  price: 0,
  professional_id: "p",
  client: null,
  professional: { name: "Ana" },
  service: null,
  ...extra,
});

/** Cliente falso que devolve as páginas na ordem pedida e anota o `or` do cursor. */
function clienteComPaginas(paginas: AtendimentoDeHoje[][]) {
  const cursores: string[] = [];
  let i = 0;
  const from = () => {
    const q: Record<string, unknown> = {};
    for (const m of ["select", "eq", "gte", "lt", "order", "limit"]) q[m] = () => q;
    q.or = (filtro: string) => {
      cursores.push(filtro);
      return q;
    };
    q.then = (ok: (r: unknown) => unknown) =>
      Promise.resolve({ data: paginas[i++] ?? [], error: null }).then(ok);
    return q;
  };
  return { cliente: { from } as never, cursores };
}

describe("atendimentos de hoje", () => {
  it("dia com mais de 1000 linhas não é cortado", async () => {
    const cheia = Array.from({ length: 1000 }, (_, i) => linha({ id: `a${i}` }));
    const { cliente, cursores } = clienteComPaginas([cheia, [linha({ id: "resto" })]]);

    const lidas = await lerAtendimentosDoDia("loja", "2026-12-14", "America/Sao_Paulo", cliente);

    expect(lidas).toHaveLength(1001);
    // uma por página seguinte: a do resto e a vazia, que confirma o fim
    expect(cursores).toHaveLength(2);
    expect(cursores[0]).toContain("id.gt.a999");
  });

  it("falha na segunda página é erro, nunca lista parcial", async () => {
    let pagina = 0;
    const from = () => {
      const q: Record<string, unknown> = {};
      for (const m of ["select", "eq", "gte", "lt", "or", "order", "limit"]) q[m] = () => q;
      q.then = (ok: (r: unknown) => unknown) =>
        Promise.resolve(
          pagina++ === 0
            ? { data: [linha()], error: null }
            : { data: null, error: { message: "caiu" } },
        ).then(ok);
      return q;
    };

    await expect(
      lerAtendimentosDoDia("loja", "2026-12-14", "America/Sao_Paulo", { from } as never),
    ).rejects.toThrow();
  });

  it("dois profissionais com o mesmo nome não se misturam; sem profissional vai por último", () => {
    const grupos = agruparPorProfissional([
      linha({ id: "1", professional_id: null, professional: null }),
      linha({ id: "2", professional_id: "p2" }),
      linha({ id: "3", professional_id: "p1" }),
    ]);

    expect(grupos.map((g) => [g.chave, g.nome])).toEqual([
      ["p2", "Ana"],
      ["p1", "Ana"],
      ["", "Sem profissional"],
    ]);
  });

  it("o caixa soma só o concluído, inclusive preço que chega como texto", () => {
    expect(
      receitaConcluida([
        linha({ status: "completed", price: "40.50" }),
        linha({ status: "completed", price: null }),
        linha({ status: "completed", price: 10 }),
        linha({ status: "confirmed", price: 99 }),
      ]),
    ).toBe(50.5);
  });

  it("o resumo não inventa categoria: só o que existe no dia", () => {
    const agora = new Date("2026-12-14T11:00:00Z");
    expect(resumoDoDia([linha(), linha()], agora)).toBe("2 hoje: 2 a vir");
    expect(resumoDoDia([linha({ status: "canceled" })], agora)).toBe("0 hoje (1 cancelado)");
  });
});
