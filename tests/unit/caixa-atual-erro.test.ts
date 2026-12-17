import { describe, expect, it, vi } from "vitest";

/*
 * Server functions do caixa do Financeiro (PLANO-BRIZU 2.3, ALTOs do Codex):
 *  - currentCashSession devolvia "nenhum caixa aberto" (null) quando a leitura
 *    falhava, e a tela oferecia "Abrir caixa" com um caixa já aberto;
 *  - closeCashSession fazia UPDATE direto em cash_register_sessions, que o papel
 *    `authenticated` não pode executar (só SELECT, INSERT), e gravava um esperado
 *    zerado se a leitura dos lançamentos falhasse. Agora fecha pela RPC
 *    transacional dz23_close_cash_session, a mesma de /admin/caixa.
 */
vi.mock("@tanstack/react-start", () => ({
  createServerFn: () => {
    let validar: (d: unknown) => unknown = (d) => d;
    const b = {
      middleware: () => b,
      validator: (v: (d: unknown) => unknown) => {
        validar = v;
        return b;
      },
      handler:
        (h: (a: { data: unknown; context: unknown }) => unknown) =>
        async (a: { data: unknown; context: unknown }) =>
          h({ data: validar(a.data), context: a.context }),
    };
    return b;
  },
}));
vi.mock("@/integrations/supabase/auth-middleware", () => ({ requireSupabaseAuth: {} }));
const log = vi.hoisted(() => ({ error: vi.fn() }));
vi.mock("@/lib/infra/logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: log.error },
}));

const { currentCashSession, closeCashSession } = await import("@/lib/financeiro/finance.functions");

const LOJA = "00000000-0000-4000-8000-000000000001";
const SESSAO = "00000000-0000-4000-8000-000000000002";

type Resposta = { data: unknown; error: unknown };

function contexto(opcoes: {
  leitura?: Resposta;
  dono?: boolean | null;
  donoErro?: { message: string };
  fechamento?: Resposta;
  escritas?: string[];
  rpcs?: Array<{ nome: string; args: unknown }>;
}) {
  const leitura = opcoes.leitura ?? { data: null, error: null };
  const q = {
    select: () => q,
    eq: () => q,
    maybeSingle: () => Promise.resolve(leitura),
    single: () => Promise.resolve(leitura),
    update: () => {
      opcoes.escritas?.push("update");
      return q;
    },
  };
  return {
    userId: "dona",
    supabase: {
      rpc: (nome: string, args: unknown) => {
        opcoes.rpcs?.push({ nome, args });
        if (nome === "is_shop_primary_owner")
          return Promise.resolve(
            opcoes.donoErro
              ? { data: null, error: opcoes.donoErro }
              : { data: opcoes.dono === undefined ? true : opcoes.dono, error: null },
          );
        return Promise.resolve(opcoes.fechamento ?? { data: null, error: null });
      },
      from: () => q,
    },
  };
}

type Chamada<D> = (a: { data: D; context: unknown }) => Promise<unknown>;
const atual = currentCashSession as unknown as Chamada<{ shopId: string }>;
const fechar = closeCashSession as unknown as Chamada<{
  sessionId: string;
  closingAmountCents: number;
  notes?: string;
}>;

describe("currentCashSession", () => {
  it("erro de leitura sobe (não vira 'sem caixa')", async () => {
    await expect(
      atual({
        data: { shopId: LOJA },
        context: contexto({ leitura: { data: null, error: { message: "permission denied" } } }),
      }),
    ).rejects.toMatchObject({ message: "permission denied" });
  });

  it("sem caixa aberto e sem erro: null", async () => {
    await expect(atual({ data: { shopId: LOJA }, context: contexto({}) })).resolves.toBeNull();
  });

  it("caixa aberto: devolve a sessão", async () => {
    const sessao = { id: "s1", status: "open" };
    await expect(
      atual({
        data: { shopId: LOJA },
        context: contexto({ leitura: { data: sessao, error: null } }),
      }),
    ).resolves.toEqual(sessao);
  });

  it("quem não é dono continua barrado", async () => {
    await expect(
      atual({ data: { shopId: LOJA }, context: contexto({ dono: false }) }),
    ).rejects.toThrow(/restrito ao dono/);
  });

  it("resposta nula da checagem também barra como 'restrito ao dono'", async () => {
    await expect(
      atual({ data: { shopId: LOJA }, context: contexto({ dono: null }) }),
    ).rejects.toThrow(/restrito ao dono/);
  });

  it("falha técnica da checagem é erro técnico com log, não 'restrito ao dono' (R26)", async () => {
    log.error.mockClear();
    const rpcs: Array<{ nome: string; args: unknown }> = [];
    const promessa = atual({
      data: { shopId: LOJA },
      context: contexto({ donoErro: { message: "conexão caiu" }, rpcs }),
    });
    await expect(promessa).rejects.toThrow(/Não foi possível conferir o acesso ao financeiro/);
    await expect(promessa).rejects.not.toThrow(/restrito/);
    expect(rpcs.map((c) => c.nome)).toEqual(["is_shop_primary_owner"]);
    expect(log.error).toHaveBeenCalledWith("[financeiro] checagem da dona falhou", {
      shop_id: LOJA,
      motivo: "conexão caiu",
    });
  });
});

describe("closeCashSession", () => {
  const sessaoDaLoja = { data: { id: SESSAO, shop_id: LOJA }, error: null };

  it("fecha pela RPC transacional e devolve o esperado do banco, sem UPDATE direto", async () => {
    const escritas: string[] = [];
    const rpcs: Array<{ nome: string; args: unknown }> = [];
    const r = await fechar({
      data: { sessionId: SESSAO, closingAmountCents: 15000, notes: "  conferido  " },
      context: contexto({
        leitura: sessaoDaLoja,
        escritas,
        rpcs,
        fechamento: {
          data: [{ ok: true, expected_cents: 14000, difference_cents: 1000, reason: null }],
          error: null,
        },
      }),
    });
    expect(r).toEqual({ ok: true, expectedCents: 14000, differenceCents: 1000 });
    expect(escritas).toEqual([]);
    expect(rpcs.at(-1)).toEqual({
      nome: "dz23_close_cash_session",
      args: { _session_id: SESSAO, _closing_amount_cents: 15000, _notes: "conferido" },
    });
  });

  it.each([
    ["session_already_closed", /já tinha sido fechado/],
    ["notes_too_long", /500 caracteres/],
    ["session_not_found", /não encontrado/],
    ["outro", /Não foi possível fechar/],
  ])("RPC recusa (%s): erro claro, nada gravado por fora", async (motivo, mensagem) => {
    const escritas: string[] = [];
    await expect(
      fechar({
        data: { sessionId: SESSAO, closingAmountCents: 100 },
        context: contexto({
          leitura: sessaoDaLoja,
          escritas,
          fechamento: { data: [{ ok: false, reason: motivo }], error: null },
        }),
      }),
    ).rejects.toThrow(mensagem);
    expect(escritas).toEqual([]);
  });

  it.each([
    ["sem o esperado", { ok: true, difference_cents: 0, reason: null }],
    ["sem a diferença", { ok: true, expected_cents: 100, reason: null }],
    ["esperado nulo", { ok: true, expected_cents: null, difference_cents: 0, reason: null }],
  ])(
    "RPC ok %s: o caixa FOI fechado, valores nulos (nem erro, nem 'esperado R$ 0,00')",
    async (_caso, linha) => {
      await expect(
        fechar({
          data: { sessionId: SESSAO, closingAmountCents: 100 },
          context: contexto({
            leitura: { data: { id: SESSAO, shop_id: LOJA }, error: null },
            fechamento: { data: [linha], error: null },
          }),
        }),
      ).resolves.toEqual({ ok: true, expectedCents: null, differenceCents: null });
    },
  );

  it("erro da RPC sobe", async () => {
    await expect(
      fechar({
        data: { sessionId: SESSAO, closingAmountCents: 100 },
        context: contexto({
          leitura: sessaoDaLoja,
          fechamento: { data: null, error: { message: "timeout" } },
        }),
      }),
    ).rejects.toMatchObject({ message: "timeout" });
  });

  it("quem não é dono não chega à RPC", async () => {
    const rpcs: Array<{ nome: string; args: unknown }> = [];
    await expect(
      fechar({
        data: { sessionId: SESSAO, closingAmountCents: 100 },
        context: contexto({ leitura: sessaoDaLoja, dono: false, rpcs }),
      }),
    ).rejects.toThrow(/restrito ao dono/);
    expect(rpcs.map((c) => c.nome)).toEqual(["is_shop_primary_owner"]);
  });

  it("sessão inexistente ou ilegível: não fecha", async () => {
    await expect(
      fechar({
        data: { sessionId: SESSAO, closingAmountCents: 100 },
        context: contexto({ leitura: { data: null, error: { message: "x" } } }),
      }),
    ).rejects.toThrow(/sessão não encontrada/);
  });
});
