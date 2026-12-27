import { afterEach, describe, expect, it, vi } from "vitest";
import { NAV_DADOS } from "@/components/admin-nav-dados";
import {
  FATURAMENTO_INDISPONIVEL,
  FATURAMENTO_SO_DA_DONA,
  PAGAMENTOS_COM_COMANDA_SEM_DATA,
  receitaDosAtendimentos,
  resumoDosPagamentos,
} from "@/lib/sofia/sofia-faturamento.server";

/**
 * Faturamento pela Sofia só da dona (PLANO-BRIZU R24 C). O banco de mentira só
 * responde RPC: qualquer leitura direta de tabela (appointments, comandas) é
 * falha do teste, porque era assim que o gerente via o faturamento.
 */
const LOJA = "11111111-1111-4111-8111-111111111111";
const AGORA = Date.parse("2026-12-15T15:00:00Z");

type Resposta = { data: unknown; error: { code?: string; message: string } | null };
type Chamada = { nome: string; args: Record<string, unknown> };

/** Sem dizer nada sobre devolução, o período não teve nenhuma. */
function banco(proprias: Record<string, Resposta>) {
  const respostas: Record<string, Resposta> = {
    brizu_sofia_devolvido: { data: 0, error: null },
    ...proprias,
  };
  const chamadas: Chamada[] = [];
  const cliente = {
    rpc: (nome: string, args: Record<string, unknown>) => {
      chamadas.push({ nome, args });
      const r = respostas[nome];
      if (!r) throw new Error(`RPC inesperada: ${nome}`);
      return Promise.resolve(r);
    },
    from: (tabela: string) => {
      throw new Error(`leitura direta de ${tabela}`);
    },
  };
  // o cliente real é SupabaseClient<Database>; aqui só rpc existe
  return { cliente: cliente as never, chamadas };
}

const NEGADO = {
  data: null,
  error: { code: "42501", message: "financeiro: restrito ao dono da loja" },
};
const QUEDA = {
  data: null,
  error: { code: "57014", message: "canceling statement due to statement timeout" },
};

afterEach(() => {
  vi.restoreAllMocks();
});

describe("query_financial (receitaDosAtendimentos)", () => {
  it("dona: lê a RPC com o início do período e devolve os números", async () => {
    const { cliente, chamadas } = banco({
      brizu_sofia_receita_atendimentos: {
        data: [{ concluidos: 3, receita: 120.5 }],
        error: null,
      },
    });
    const r = await receitaDosAtendimentos(cliente, LOJA, 30, AGORA);
    expect(chamadas).toEqual([
      {
        nome: "brizu_sofia_receita_atendimentos",
        args: { _shop_id: LOJA, _desde: "2026-11-15T15:00:00.000Z" },
      },
      {
        nome: "brizu_sofia_devolvido",
        args: { _shop_id: LOJA, _desde: "2026-11-15T15:00:00.000Z" },
      },
    ]);
    expect(r).toEqual({ period_days: 30, completed: 3, revenue_brl: 120.5, avg_ticket_brl: 40.17 });
  });

  it("dona sem atendimento: zeros, sem dividir por zero", async () => {
    const { cliente } = banco({
      brizu_sofia_receita_atendimentos: { data: [{ concluidos: 0, receita: 0 }], error: null },
    });
    expect(await receitaDosAtendimentos(cliente, LOJA, 7, AGORA)).toEqual({
      period_days: 7,
      completed: 0,
      revenue_brl: 0,
      avg_ticket_brl: 0,
    });
  });

  it("gerente (42501): só a frase, nenhum número e nada no log", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const { cliente } = banco({ brizu_sofia_receita_atendimentos: NEGADO });
    const r = await receitaDosAtendimentos(cliente, LOJA, 30, AGORA);
    expect(r).toEqual({ info: FATURAMENTO_SO_DA_DONA });
    expect(r).toEqual({ info: "O faturamento é só da dona do estabelecimento." });
    expect(log).not.toHaveBeenCalled();
  });

  it("queda do banco: frase para a Sofia, motivo técnico só no log", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const { cliente } = banco({ brizu_sofia_receita_atendimentos: QUEDA });
    const r = await receitaDosAtendimentos(cliente, LOJA, 30, AGORA);
    expect(r).toEqual({ error: FATURAMENTO_INDISPONIVEL });
    expect(JSON.stringify(r)).not.toMatch(/statement|timeout|57014/);
    expect(log).toHaveBeenCalledWith(
      "[sofia] query_financial falhou",
      expect.objectContaining({ shop_id: LOJA, codigo: "57014" }),
    );
  });

  it("resposta sem linha: indisponível, nunca zero inventado", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const { cliente } = banco({ brizu_sofia_receita_atendimentos: { data: [], error: null } });
    expect(await receitaDosAtendimentos(cliente, LOJA, 30, AGORA)).toEqual({
      error: FATURAMENTO_INDISPONIVEL,
    });
  });
});

describe("query_payments (resumoDosPagamentos)", () => {
  it("dona: lê a RPC da tela de Pagamentos e soma o líquido por método", async () => {
    const { cliente, chamadas } = banco({
      brizu_financeiro_pagamentos: {
        data: {
          linhas: [
            { metodo: "pix", quantidade: 2, liquido_cents: 2000 },
            { metodo: null, quantidade: 1, liquido_cents: 700 },
            { metodo: "cash", quantidade: 3, liquido_cents: 900 },
            // parte online de duas das comandas acima: entra no total, não na contagem
            { metodo: "online", quantidade: 2, liquido_cents: 1200 },
          ],
          comandas: 6,
          fechada_sem_data: null,
        },
        error: null,
      },
    });
    const r = await resumoDosPagamentos(cliente, LOJA, 30, AGORA);
    expect(chamadas).toEqual([
      {
        nome: "brizu_financeiro_pagamentos",
        args: {
          _shop_id: LOJA,
          _inicio: "2026-11-15T15:00:00.000Z",
          _fim: "2026-12-15T15:01:00.000Z",
        },
      },
      {
        nome: "brizu_sofia_devolvido",
        args: { _shop_id: LOJA, _desde: "2026-11-15T15:00:00.000Z" },
      },
    ]);
    expect(r).toEqual({
      period_days: 30,
      comandas_closed: 6,
      total_brl: 48,
      avg_ticket_per_comanda_brl: 8,
      top_payment_method: "cash",
      methods_breakdown: { pix: 2, indefinido: 1, cash: 3, online: 2 },
    });
  });

  it("comanda de 50 com 20 online: 1 comanda, ticket de 50", async () => {
    const { cliente } = banco({
      brizu_financeiro_pagamentos: {
        data: {
          linhas: [
            { metodo: "cash", quantidade: 1, liquido_cents: 3000 },
            { metodo: "online", quantidade: 1, liquido_cents: 2000 },
          ],
          comandas: 1,
          fechada_sem_data: null,
        },
        error: null,
      },
    });
    expect(await resumoDosPagamentos(cliente, LOJA, 30, AGORA)).toMatchObject({
      comandas_closed: 1,
      total_brl: 50,
      avg_ticket_per_comanda_brl: 50,
      methods_breakdown: { cash: 1, online: 1 },
    });
  });

  it("pacote e clube entram no total, e o ticket continua só das comandas", async () => {
    const { cliente } = banco({
      brizu_financeiro_pagamentos: {
        data: {
          linhas: [
            { metodo: "pix", quantidade: 3, liquido_cents: 40000 },
            { metodo: "debit", quantidade: 1, liquido_cents: 8000 },
          ],
          comandas: 2,
          pacotes: 1,
          pacotes_cents: 30000,
          clube: 1,
          clube_cents: 8000,
          devolvido_cents: 0,
          fechada_sem_data: null,
        },
        error: null,
      },
    });
    expect(await resumoDosPagamentos(cliente, LOJA, 30, AGORA)).toMatchObject({
      total_brl: 480,
      comandas_closed: 2,
      avg_ticket_per_comanda_brl: 50,
      packages_sold: 1,
      packages_brl: 300,
      club_payments: 1,
      club_brl: 80,
    });
  });

  it("dona sem comanda no período: zeros", async () => {
    const { cliente } = banco({
      brizu_financeiro_pagamentos: {
        data: { linhas: [], comandas: 0, fechada_sem_data: null },
        error: null,
      },
    });
    expect(await resumoDosPagamentos(cliente, LOJA, 1, AGORA)).toEqual({
      period_days: 1,
      comandas_closed: 0,
      total_brl: 0,
      avg_ticket_per_comanda_brl: 0,
      top_payment_method: null,
      methods_breakdown: {},
    });
  });

  it("gerente (42501): só a frase, nenhum número", async () => {
    const { cliente } = banco({ brizu_financeiro_pagamentos: NEGADO });
    expect(await resumoDosPagamentos(cliente, LOJA, 30, AGORA)).toEqual({
      info: FATURAMENTO_SO_DA_DONA,
    });
  });

  it("o caminho que a Sofia manda conferir existe no menu, com o mesmo nome", () => {
    const [, grupo, tela] = /Confira em (.+) > (.+)\.$/.exec(PAGAMENTOS_COM_COMANDA_SEM_DATA)!;
    const doMenu = NAV_DADOS.flatMap((e) =>
      "children" in e && e.label === grupo ? e.children.filter((c) => c.label === tela) : [],
    );
    expect(doMenu.map((c) => c.to)).toEqual(["/admin/financeiro/cartoes"]);
  });

  it("comanda fechada sem data: não dá total menor que o real", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const { cliente } = banco({
      brizu_financeiro_pagamentos: {
        data: {
          linhas: [{ metodo: "pix", quantidade: 1, liquido_cents: 1000 }],
          comandas: 1,
          fechada_sem_data: "c0ffee00-0000-4000-8000-000000000001",
        },
        error: null,
      },
    });
    const r = await resumoDosPagamentos(cliente, LOJA, 30, AGORA);
    expect(r).toEqual({ info: PAGAMENTOS_COM_COMANDA_SEM_DATA });
    expect(JSON.stringify(r)).not.toMatch(/\d/);
    // o id vai para o log, para a comanda poder ser corrigida
    expect(log).toHaveBeenCalledWith(
      "[sofia] query_payments indisponível",
      expect.objectContaining({ motivo: expect.stringContaining("c0ffee00") }),
    );
  });

  it("queda do banco: frase para a Sofia, motivo técnico só no log", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const { cliente } = banco({ brizu_financeiro_pagamentos: QUEDA });
    const r = await resumoDosPagamentos(cliente, LOJA, 30, AGORA);
    expect(r).toEqual({ error: FATURAMENTO_INDISPONIVEL });
    expect(log).toHaveBeenCalledWith(
      "[sofia] query_payments falhou",
      expect.objectContaining({ codigo: "57014" }),
    );
  });

  it.each([
    ["resposta nula", null],
    ["sem a lista de linhas", { fechada_sem_data: null }],
    [
      "linha ilegível",
      { linhas: [{ metodo: "pix", quantidade: "x", liquido_cents: 1 }], comandas: 1 },
    ],
    [
      "sem a contagem de comandas",
      { linhas: [{ metodo: "pix", quantidade: 1, liquido_cents: 1 }] },
    ],
  ])("%s: indisponível, nunca zero inventado", async (_caso, data) => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const { cliente } = banco({ brizu_financeiro_pagamentos: { data, error: null } });
    expect(await resumoDosPagamentos(cliente, LOJA, 30, AGORA)).toEqual({
      error: FATURAMENTO_INDISPONIVEL,
    });
  });
});

describe("o devolvido ao lado do faturamento (brizu_sofia_devolvido)", () => {
  const RECEITA = {
    brizu_sofia_receita_atendimentos: { data: [{ concluidos: 2, receita: 100 }], error: null },
  };
  const PAGAMENTOS = {
    brizu_financeiro_pagamentos: {
      data: {
        linhas: [{ metodo: "pix", quantidade: 2, liquido_cents: 10000 }],
        comandas: 2,
        fechada_sem_data: null,
      },
      error: null,
    },
  };

  it("vem à parte, e o faturamento não muda", async () => {
    const devolvido = { brizu_sofia_devolvido: { data: 3050, error: null } };
    expect(
      await receitaDosAtendimentos(banco({ ...RECEITA, ...devolvido }).cliente, LOJA, 30, AGORA),
    ).toMatchObject({ revenue_brl: 100, avg_ticket_brl: 50, refunded_brl: 30.5 });
    expect(
      await resumoDosPagamentos(banco({ ...PAGAMENTOS, ...devolvido }).cliente, LOJA, 30, AGORA),
    ).toMatchObject({ total_brl: 100, avg_ticket_per_comanda_brl: 50, refunded_brl: 30.5 });
  });

  it("não lido, não vira faturamento sem aviso: tudo indisponível", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    for (const ruim of [QUEDA, { data: null, error: null }, { data: "x", error: null }]) {
      const falha = { brizu_sofia_devolvido: ruim };
      expect(
        await receitaDosAtendimentos(banco({ ...RECEITA, ...falha }).cliente, LOJA, 30, AGORA),
      ).toEqual({ error: FATURAMENTO_INDISPONIVEL });
      expect(
        await resumoDosPagamentos(banco({ ...PAGAMENTOS, ...falha }).cliente, LOJA, 30, AGORA),
      ).toEqual({ error: FATURAMENTO_INDISPONIVEL });
    }
  });
});
