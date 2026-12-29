import { describe, expect, it, vi } from "vitest";

// /app/pacotes (migração 20261124002720): listMyPackages lê só pela RPC
// brizu_meus_pacotes, nunca as tabelas direto (a RLS delas é só da equipe, e o
// cliente via "nenhum pacote"); erro do banco vira frase e vai ao log.

const log = vi.hoisted(() => ({ error: vi.fn() }));

vi.mock("@tanstack/react-start", () => ({
  createServerFn: () => {
    const b = {
      middleware: () => b,
      validator: () => b,
      handler:
        (h: (a: { data: unknown; context: unknown }) => unknown) =>
        async (a: { data?: unknown; context: unknown }) =>
          h({ data: a.data, context: a.context }),
    };
    return b;
  },
}));
vi.mock("@/integrations/supabase/auth-middleware", () => ({ requireSupabaseAuth: {} }));
vi.mock("@/lib/infra/logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: log.error, debug: vi.fn() },
}));

const { listMyPackages } = await import("@/lib/financeiro/packages.functions");
const { jaVenceu, percentualUsado, sessoesRestantes, situacaoDoPacote } =
  await import("@/lib/cliente/meus-pacotes");

type Resposta = { data: unknown; error: { code?: string; message: string } | null };
function contexto(resposta: Resposta) {
  const rpcs: Array<{ nome: string; args: unknown }> = [];
  return {
    rpcs,
    ctx: {
      userId: "u1",
      supabase: {
        rpc: (nome: string, args?: unknown) => {
          rpcs.push({ nome, args });
          return Promise.resolve(resposta);
        },
        from: (tabela: string) => {
          throw new Error(`leitura direta de ${tabela}`);
        },
      },
    },
  };
}
const chamar = (ctx: unknown) =>
  (listMyPackages as unknown as (a: { context: unknown }) => Promise<unknown>)({ context: ctx });

const PACOTE = {
  id: "p1",
  status: "active",
  total_sessoes: 4,
  sessoes_usadas: 1,
  comprado_em: "2026-12-14T12:00:00Z",
  vence_em: "2027-01-13T12:00:00Z",
  pacote: "Pacote 4 cortes",
  descricao: null,
  servicos: ["Barba", "Corte"],
  loja: "Prova",
  loja_slug: "prova",
  loja_fuso: "America/Manaus",
  devolvido_cents: 0,
  cancelado_em: null,
};

describe("listMyPackages", () => {
  it("lê só a RPC brizu_meus_pacotes, sem argumentos, e devolve os pacotes", async () => {
    const { ctx, rpcs } = contexto({ data: [PACOTE], error: null });
    expect(await chamar(ctx)).toEqual([PACOTE]);
    expect(rpcs).toEqual([{ nome: "brizu_meus_pacotes", args: undefined }]);
  });

  it("serviços nulos viram lista vazia", async () => {
    const { ctx } = contexto({ data: [{ ...PACOTE, servicos: null }], error: null });
    expect(await chamar(ctx)).toEqual([{ ...PACOTE, servicos: [] }]);
  });

  it("erro do banco: frase para a tela, motivo só no log", async () => {
    log.error.mockClear();
    const { ctx } = contexto({
      data: null,
      error: { code: "57014", message: "canceling statement due to statement timeout" },
    });
    const falha = await chamar(ctx).then(
      () => null,
      (e: unknown) => e as Error,
    );
    expect(falha?.message).toBe("Não foi possível carregar seus pacotes agora. Tente de novo.");
    expect(log.error).toHaveBeenCalledWith(
      "[pacotes] leitura dos pacotes do cliente falhou",
      expect.objectContaining({ codigo: "57014" }),
    );
  });

  it("resposta sem lista: falha, nunca 'nenhum pacote' em silêncio", async () => {
    const { ctx } = contexto({ data: null, error: null });
    await expect(chamar(ctx)).rejects.toThrow("Não foi possível carregar seus pacotes");
  });
});

describe("regras da tela", () => {
  it("sessões restantes e percentual, sem passar dos limites", () => {
    expect(sessoesRestantes({ total_sessoes: 4, sessoes_usadas: 1 })).toBe(3);
    expect(sessoesRestantes({ total_sessoes: 2, sessoes_usadas: 5 })).toBe(0);
    expect(percentualUsado({ total_sessoes: 4, sessoes_usadas: 1 })).toBe(25);
    expect(percentualUsado({ total_sessoes: 0, sessoes_usadas: 0 })).toBe(100);
    expect(percentualUsado({ total_sessoes: 2, sessoes_usadas: 5 })).toBe(100);
  });

  it("ativo com a validade passada aparece como vencido; o resto, como gravado", () => {
    const agora = Date.parse("2026-12-15T12:00:00Z");
    expect(situacaoDoPacote({ status: "active", vence_em: "2026-12-15T11:59:59Z" }, agora)).toBe(
      "expired",
    );
    expect(situacaoDoPacote({ status: "active", vence_em: "2026-12-15T12:00:01Z" }, agora)).toBe(
      "active",
    );
    expect(situacaoDoPacote({ status: "active", vence_em: null }, agora)).toBe("active");
    expect(situacaoDoPacote({ status: "depleted", vence_em: "2020-01-01T00:00:00Z" }, agora)).toBe(
      "depleted",
    );
  });

  it("jaVenceu olha só a data, no limite exato inclusive", () => {
    const agora = Date.parse("2026-12-15T12:00:00Z");
    expect(jaVenceu({ vence_em: "2026-12-15T12:00:00Z" }, agora)).toBe(true);
    expect(jaVenceu({ vence_em: "2026-12-15T12:00:01Z" }, agora)).toBe(false);
    expect(jaVenceu({ vence_em: null }, agora)).toBe(false);
  });
});
