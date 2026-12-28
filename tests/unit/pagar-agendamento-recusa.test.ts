import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

// Correção 2b, no nível da RESPOSTA FINAL ao cliente: credencial da Stripe recusada
// (ou qualquer "tente de novo") nunca vira "pague no local" nem solta a reserva do
// horário — senão o cliente poderia pagar por fora e a sessão da Stripe ainda viva
// cobrar de novo. Só as recusas definitivas (a loja de fato não cobra online)
// soltam a reserva.

const sb = vi.hoisted(() => ({ rpcs: [] as string[] }));
const cobranca = vi.hoisted(() => ({ resultado: null as unknown, falha: null as unknown }));

vi.mock("@/integrations/supabase/client.server", () => ({
  supabaseAdmin: {
    rpc: (nome: string) => {
      sb.rpcs.push(nome);
      return Promise.resolve({ data: "solta", error: null });
    },
  },
}));
vi.mock("@/lib/infra/logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
vi.mock("@/lib/financeiro/cobranca-cliente.server", async (orig) => ({
  ...(await orig<typeof import("@/lib/financeiro/cobranca-cliente.server")>()),
  cobrancaDoAgendamento: async () => {
    if (cobranca.falha) throw cobranca.falha;
    return cobranca.resultado;
  },
}));

const POSSE = { agendamentoId: "ag-1", lojaId: "loja-1", clienteId: "cli-1" } as never;
const fabrica = () => ({ checkout: {} }) as never;

// Aquece a importação do módulo (transform + carga, de 2,5 a 5 s com o cache frio) fora do prazo de um
// caso: ela custava o primeiro caso do arquivo, que passava de 5 s numa máquina fria ou ocupada.
// Prazo do hook próprio, só para isto.
beforeAll(async () => {
  await import("@/lib/financeiro/pagamento-agendamento.server");
}, 60_000);

beforeEach(() => {
  sb.rpcs = [];
  cobranca.resultado = null;
  cobranca.falha = null;
});

describe("pagarAgendamento: quando a reserva do horário é solta", () => {
  it("'tente de novo' (ex.: credencial recusada pela Stripe): mantém a reserva", async () => {
    cobranca.resultado = { tipo: "indisponivel", motivo: "tentar_de_novo" };
    const { pagarAgendamento } = await import("@/lib/financeiro/pagamento-agendamento.server");
    const r = await pagarAgendamento(POSSE, fabrica);
    expect(r).toEqual({ tipo: "indisponivel", motivo: "tentar_de_novo" });
    expect(sb.rpcs).toEqual([]);
  });

  it("exceção da Stripe (401/403 sem tratamento): 'tente de novo' e mantém a reserva", async () => {
    cobranca.falha = Object.assign(new Error("chave recusada"), {
      type: "StripeAuthenticationError",
      statusCode: 401,
    });
    const { pagarAgendamento } = await import("@/lib/financeiro/pagamento-agendamento.server");
    const r = await pagarAgendamento(POSSE, fabrica);
    expect(r).toEqual({ tipo: "indisponivel", motivo: "tentar_de_novo" });
    expect(sb.rpcs).toEqual([]);
  });

  it("motivo novo/desconhecido: mantém a reserva (lista BRANCA de recusas)", async () => {
    cobranca.resultado = { tipo: "indisponivel", motivo: "motivo_que_ainda_nao_existe" };
    const { pagarAgendamento } = await import("@/lib/financeiro/pagamento-agendamento.server");
    await pagarAgendamento(POSSE, fabrica);
    expect(sb.rpcs).toEqual([]);
  });

  it.each([
    "subconta_inativa",
    "sem_meio",
    "termos_pendentes",
    "taxa_invalida",
    "stripe_producao_bloqueada",
  ])(
    "recusa definitiva (%s): solta a reserva (pagamento no local, sem sessão da Stripe)",
    async (motivo) => {
      cobranca.resultado = { tipo: "indisponivel", motivo };
      const { pagarAgendamento } = await import("@/lib/financeiro/pagamento-agendamento.server");
      const r = await pagarAgendamento(POSSE, fabrica);
      expect(r).toEqual({ tipo: "indisponivel", motivo });
      expect(sb.rpcs).toEqual(["brizu_soltar_reserva_sem_cobranca"]);
    },
  );
});
