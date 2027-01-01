/**
 * Pix pago cuja ativação do plano falha: o pagamento fica guardado para nova tentativa, a plataforma é avisada na hora
 * e a rotina de cobrança deixa de sair como sucesso. Antes a falha só ia para o registro do servidor.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  charges: [] as Record<string, unknown>[],
  travaErro: false,
  travaOcupada: false,
  retomadaErro: false,
  avisar: vi.fn(),
  resolver: vi.fn(),
}));

vi.mock("@/integrations/supabase/client.server", async () => {
  const { makeSupabaseMock } = await import("../setup/supabase-mock");
  return {
    get supabaseAdmin() {
      const sb = makeSupabaseMock(
        { pix_charges: state.charges, shops: [] },
        {
          gravar: true,
          rpc: {
            brizu_tomar_ativacao_pix: () =>
              state.travaErro
                ? { data: null, error: { message: "fora" } }
                : { data: !state.travaOcupada, error: null },
            brizu_renovar_ativacao_pix: () => true,
            brizu_soltar_ativacao_pix: () => true,
          },
        },
      );
      const from = sb.from.bind(sb);
      return Object.assign(sb, {
        from: (tabela: string) => {
          const consulta = from(tabela) as unknown as Record<
            string,
            (...args: unknown[]) => unknown
          >;
          if (state.retomadaErro && tabela === "pix_charges") {
            const is = consulta.is.bind(consulta);
            consulta.is = (coluna, valor) => {
              if (coluna !== "ativado_em") return is(coluna, valor);
              const quebrada = {
                order: () => quebrada,
                limit: async () => ({ data: null, error: { message: "fora" } }),
              };
              return quebrada;
            };
          }
          return consulta;
        },
      });
    },
  };
});
vi.mock("@/lib/plataforma/aviso-da-plataforma.server", () => ({
  avisarAPlataforma: state.avisar,
  resolverAvisoDaPlataforma: state.resolver,
}));
vi.mock("@/lib/infra/logger", () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));

import { reconcilePendingPixCharges } from "@/lib/financeiro/billing.server";

const paga = () => ({
  id: "paga-a",
  shop_id: "shop-a",
  status: "paid",
  // plano que não se reconhece: a ativação grava o resultado sem depender do resto da cobrança
  plan_code: "sem-plano",
  paid_at: "2026-12-30T12:00:00Z",
  ativado_em: null as string | null,
  ativacao_resultado: null as string | null,
});

beforeEach(() => {
  state.charges = [paga()];
  state.travaErro = false;
  state.travaOcupada = false;
  state.retomadaErro = false;
  state.avisar.mockReset();
  state.resolver.mockReset();
  vi.stubEnv("WOOVI_APP_ID", "synthetic-provider");
});
afterEach(() => vi.unstubAllEnvs());

describe("Pix pago sem o plano ativado", () => {
  it("conta a falha, mantém o pagamento na fila e avisa a plataforma sem dado de pessoa", async () => {
    state.travaErro = true;
    expect(await reconcilePendingPixCharges()).toMatchObject({
      semAtivar: 1,
      retomadaFalhou: false,
    });
    expect(state.charges[0]).toMatchObject({ status: "paid", ativado_em: null });
    expect(state.avisar).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: "pix.pago_sem_plano",
        chave: "paga-a",
        severity: "critical",
        message: expect.stringContaining("paga-a"),
      }),
    );
    expect(state.resolver).not.toHaveBeenCalled();
  });

  it("a tentativa seguinte ativa e fecha o aviso", async () => {
    state.travaErro = true;
    await reconcilePendingPixCharges();
    state.travaErro = false;
    expect(await reconcilePendingPixCharges()).toMatchObject({ semAtivar: 0 });
    expect(state.charges[0].ativado_em).not.toBeNull();
    expect(state.resolver).toHaveBeenCalledWith("pix.pago_sem_plano", "paga-a");
  });

  it("outra execução ativando a mesma loja não é falha nem vira aviso", async () => {
    state.travaOcupada = true;
    expect(await reconcilePendingPixCharges()).toMatchObject({ semAtivar: 0 });
    expect(state.avisar).not.toHaveBeenCalled();
  });

  it("a busca dos pagos sem ativação que falha também aparece", async () => {
    state.retomadaErro = true;
    expect(await reconcilePendingPixCharges()).toMatchObject({ retomadaFalhou: true });
  });
});
