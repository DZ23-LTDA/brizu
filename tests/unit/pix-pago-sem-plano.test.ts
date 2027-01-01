/**
 * Pix pago que não vira plano: o pagamento fica guardado, a plataforma é avisada (na falha da ativação e no tratamento
 * manual) e o aviso só fecha quando não há mais o que fazer. O aviso é gravado de verdade na tabela simulada.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  charges: [] as Record<string, unknown>[],
  avisos: [] as Record<string, unknown>[],
  travaErro: false,
  travaOcupada: false,
  retomadaErro: false,
  fechamentoErro: false,
}));

vi.mock("@/integrations/supabase/client.server", async () => {
  const { makeSupabaseMock } = await import("../setup/supabase-mock");
  return {
    get supabaseAdmin() {
      const sb = makeSupabaseMock(
        { pix_charges: state.charges, platform_notifications: state.avisos, shops: [] },
        {
          gravar: true,
          padroes: {
            platform_notifications: { resolved_at: null, created_at: new Date().toISOString() },
          },
          erros: state.fechamentoErro
            ? { "platform_notifications.update": { message: "fora" } }
            : {},
          rpc: {
            brizu_tomar_ativacao_pix: (args) =>
              state.travaErro || (args as { _shop_id: string })._shop_id.startsWith("falha")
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
              const resposta = Promise.resolve({ data: null, error: { message: "fora" } });
              const quebrada = Object.assign(resposta, {
                order: () => quebrada,
                range: () => quebrada,
              });
              return quebrada;
            };
          }
          return consulta;
        },
      });
    },
  };
});
vi.mock("@/lib/infra/logger", () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));

import { reconcilePendingPixCharges } from "@/lib/financeiro/billing.server";
import { idFixo } from "@/lib/infra/id-fixo.server";

const diasAtras = (n: number) => new Date(Date.now() - n * 86_400_000).toISOString();
const paga = (extra: Record<string, unknown> = {}) => ({
  id: "paga-a",
  shop_id: "shop-a",
  status: "paid",
  // plano que não se reconhece: a ativação grava o resultado sem depender do resto da cobrança
  plan_code: "sem-plano",
  created_at: diasAtras(2),
  paid_at: diasAtras(2),
  ativado_em: null as string | null,
  ativacao_resultado: null as string | null,
  ...extra,
});
const abertos = (kind: string) =>
  state.avisos.filter((a) => a.kind === kind && a.resolved_at === null);

beforeEach(() => {
  state.charges = [paga()];
  state.avisos = [];
  state.travaErro = false;
  state.travaOcupada = false;
  state.retomadaErro = false;
  state.fechamentoErro = false;
  vi.stubEnv("WOOVI_APP_ID", "synthetic-provider");
});
afterEach(() => vi.unstubAllEnvs());

describe("Pix pago sem o plano ativado", () => {
  it("conta a falha, mantém o pagamento na fila e avisa a plataforma uma vez, sem dado de pessoa", async () => {
    state.travaErro = true;
    expect(await reconcilePendingPixCharges()).toMatchObject({
      semAtivar: 1,
      retomadaFalhou: false,
    });
    await reconcilePendingPixCharges();
    expect(state.charges[0]).toMatchObject({ status: "paid", ativado_em: null });
    expect(abertos("pix.pago_sem_plano")).toHaveLength(1);
    expect(abertos("pix.pago_sem_plano")[0]).toMatchObject({
      severity: "critical",
      message: expect.stringContaining("paga-a"),
      metadata: { cobranca: "paga-a" },
    });
  });

  it("tratamento manual não some: fecha o aviso da falha e abre o de conferência", async () => {
    state.travaErro = true;
    await reconcilePendingPixCharges();
    state.travaErro = false;
    await reconcilePendingPixCharges();
    expect(state.charges[0].ativacao_resultado).toBe("plano_invalido_manual");
    expect(abertos("pix.pago_sem_plano")).toHaveLength(0);
    expect(abertos("pix.pago_a_conferir")).toHaveLength(1);
    expect(abertos("pix.pago_a_conferir")[0]).toMatchObject({ severity: "critical" });
  });

  it.each(["duplicado_manual", "vencido_manual", "conferir_manual", "plano_invalido_manual"])(
    "cobrança já marcada %s sem aviso ganha um na rodada seguinte",
    async (resultado) => {
      state.charges = [paga({ ativado_em: "2026-12-30T12:01:00Z", ativacao_resultado: resultado })];
      await reconcilePendingPixCharges();
      await reconcilePendingPixCharges();
      expect(abertos("pix.pago_a_conferir")).toHaveLength(1);
    },
  );

  it("cobrança a conferir sem data de pagamento também ganha o aviso que faltou", async () => {
    state.charges = [
      paga({
        paid_at: null,
        ativado_em: diasAtras(1),
        ativacao_resultado: "conferir_manual",
      }),
      paga({
        id: "antiga",
        created_at: diasAtras(400),
        paid_at: null,
        ativado_em: diasAtras(400),
        ativacao_resultado: "conferir_manual",
      }),
    ];
    await reconcilePendingPixCharges();
    expect(abertos("pix.pago_a_conferir").map((a) => a.metadata)).toEqual([{ cobranca: "paga-a" }]);
  });

  it("fechamento que falhou é refeito na rodada seguinte", async () => {
    state.travaErro = true;
    await reconcilePendingPixCharges();
    state.travaErro = false;
    state.fechamentoErro = true;
    await reconcilePendingPixCharges();
    expect(abertos("pix.pago_sem_plano")).toHaveLength(1);
    state.fechamentoErro = false;
    await reconcilePendingPixCharges();
    expect(abertos("pix.pago_sem_plano")).toHaveLength(0);
  });

  it("muitos pagos que sempre falham não deixam os outros sem tentativa", async () => {
    state.charges = [
      ...Array.from({ length: 60 }, (_, i) =>
        paga({ id: `velha-${i}`, shop_id: `falha-${i}`, paid_at: "2026-12-01T12:00:00Z" }),
      ),
      paga(),
    ];
    expect(await reconcilePendingPixCharges()).toMatchObject({ semAtivar: 60 });
    expect(state.charges.at(-1)!.ativado_em).not.toBeNull();
  });

  it("cobrança manual antiga ganha aviso mesmo com muitas mais novas", async () => {
    state.charges = Array.from({ length: 120 }, (_, i) =>
      paga({ id: `m-${i}`, ativado_em: "x", ativacao_resultado: "vencido_manual" }),
    );
    await reconcilePendingPixCharges();
    expect(abertos("pix.pago_a_conferir")).toHaveLength(120);
  });

  it("aviso que já não vale fecha mesmo atrás de centenas que continuam valendo", async () => {
    const aviso = (kind: string, cobranca: string) => ({
      id: `${kind}:${cobranca}`,
      kind,
      metadata: { cobranca },
      resolved_at: null,
    });
    state.charges = [
      ...Array.from({ length: 600 }, (_, i) =>
        paga({ id: `m-${i}`, ativado_em: "x", ativacao_resultado: "vencido_manual" }),
      ),
      paga({ ativado_em: "x", ativacao_resultado: "aplicado" }),
    ];
    state.avisos = [
      ...Array.from({ length: 600 }, (_, i) => aviso("pix.pago_a_conferir", `m-${i}`)),
      // o id tem de ser o mesmo que o app calcula para conseguir fechar
      { ...aviso("pix.pago_sem_plano", "paga-a"), id: idFixo("pix.pago_sem_plano:paga-a") },
    ];
    await reconcilePendingPixCharges();
    expect(abertos("pix.pago_sem_plano")).toHaveLength(0);
    expect(abertos("pix.pago_a_conferir")).toHaveLength(600);
  });

  it("sem tempo, a varredura dos avisos para e deixa o resto para a próxima rodada", async () => {
    state.charges = Array.from({ length: 3 }, (_, i) =>
      paga({ id: `m-${i}`, ativado_em: "x", ativacao_resultado: "vencido_manual" }),
    );
    const agora = Date.now();
    const relogio = vi
      .spyOn(Date, "now")
      .mockReturnValueOnce(agora)
      .mockReturnValue(agora + 600_000);
    await reconcilePendingPixCharges();
    relogio.mockRestore();
    expect(abertos("pix.pago_a_conferir")).toHaveLength(0);
    await reconcilePendingPixCharges();
    expect(abertos("pix.pago_a_conferir")).toHaveLength(3);
  });

  it("o que o tempo não deixou nem tentar conta como pago sem plano, não como sucesso", async () => {
    state.charges = [paga({ id: "a" }), paga({ id: "b", shop_id: "shop-b" })];
    const agora = Date.now();
    const relogio = vi
      .spyOn(Date, "now")
      .mockReturnValueOnce(agora)
      .mockReturnValue(agora + 600_000);
    expect(await reconcilePendingPixCharges()).toMatchObject({ semAtivar: 2 });
    relogio.mockRestore();
  });

  it("a leitura tem limite: o que ficou fora do lote conta como não tentado", async () => {
    state.charges = Array.from({ length: 250 }, (_, i) => paga({ id: `p-${i}` }));
    expect(await reconcilePendingPixCharges()).toMatchObject({ semAtivar: 50 });
    expect(state.charges.filter((c) => c.ativacao_resultado)).toHaveLength(200);
  });

  it("a varredura dos avisos olha um período: cobrança muito antiga não é relida, aviso aberto fecha", async () => {
    state.charges = [
      paga({
        id: "antiga",
        paid_at: diasAtras(400),
        ativado_em: "x",
        ativacao_resultado: "vencido_manual",
      }),
      paga({ id: "velha-ativada", paid_at: diasAtras(400), ativado_em: "x" }),
    ];
    state.avisos = [
      {
        id: idFixo("pix.pago_sem_plano:velha-ativada"),
        kind: "pix.pago_sem_plano",
        metadata: { cobranca: "velha-ativada" },
        created_at: diasAtras(399),
        resolved_at: null,
      },
    ];
    await reconcilePendingPixCharges();
    expect(abertos("pix.pago_a_conferir")).toHaveLength(0);
    expect(abertos("pix.pago_sem_plano")).toHaveLength(0);
  });

  it("outra execução com a trava não vira aviso, mas segue pendente até ativar: ela pode ter caído", async () => {
    state.travaOcupada = true;
    expect(await reconcilePendingPixCharges()).toMatchObject({ semAtivar: 1 });
    expect(state.avisos).toHaveLength(0);
    expect(state.charges[0].ativado_em).toBeNull();
    state.travaOcupada = false;
    expect(await reconcilePendingPixCharges()).toMatchObject({ semAtivar: 0 });
    expect(state.charges[0].ativado_em).not.toBeNull();
    expect(abertos("pix.pago_sem_plano")).toHaveLength(0);
  });

  it("a busca dos pagos sem ativação que falha também aparece", async () => {
    state.retomadaErro = true;
    expect(await reconcilePendingPixCharges()).toMatchObject({ retomadaFalhou: true });
  });
});
