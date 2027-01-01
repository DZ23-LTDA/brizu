import { describe, expect, it } from "vitest";
import { fidelidadeEmUso } from "@/lib/clientes/clientes-da-loja";

// PH-09 (D1 do orquestrador): o programa de pontos está em uso quando a loja tem
// recompensa ativa OU algum cliente com pontos ou cashback acima de zero.
type Chamada = { tabela: string; filtros: string[] };

function clienteFalso(contagens: Record<string, number | null>, erro = false) {
  const chamadas: Chamada[] = [];
  const cliente = {
    from(tabela: string) {
      const c: Chamada = { tabela, filtros: [] };
      chamadas.push(c);
      const q = {
        select: () => q,
        eq: (col: string, v: unknown) => (c.filtros.push(`${col}=${String(v)}`), q),
        or: (f: string) => (c.filtros.push(`or:${f}`), q),
        then: (ok: (r: unknown) => unknown) =>
          ok({ count: contagens[tabela] ?? null, error: erro ? { message: "x" } : null }),
      };
      return q;
    },
  };
  return { cliente: cliente as never, chamadas };
}

describe("fidelidadeEmUso", () => {
  it.each([
    [{ loyalty_rewards: 1, clients: 0 }, true],
    [{ loyalty_rewards: 0, clients: 3 }, true],
    [{ loyalty_rewards: 0, clients: 0 }, false],
  ])("%j -> %s", async (contagens, esperado) => {
    const { cliente } = clienteFalso(contagens);
    expect(await fidelidadeEmUso("loja-a", cliente)).toBe(esperado);
  });

  it("filtra pela loja, pela recompensa ativa e pelo saldo acima de zero", async () => {
    const { cliente, chamadas } = clienteFalso({ loyalty_rewards: 0, clients: 0 });
    await fidelidadeEmUso("loja-a", cliente);
    expect(chamadas).toEqual([
      { tabela: "loyalty_rewards", filtros: ["shop_id=loja-a", "active=true"] },
      {
        tabela: "clients",
        filtros: ["shop_id=loja-a", "or:loyalty_points.gt.0,cashback_balance.gt.0"],
      },
    ]);
  });

  it("erro na leitura vira exceção (a tela mantém a coluna)", async () => {
    const { cliente } = clienteFalso({ loyalty_rewards: 0, clients: 0 }, true);
    await expect(fidelidadeEmUso("loja-a", cliente)).rejects.toThrow();
  });
});
