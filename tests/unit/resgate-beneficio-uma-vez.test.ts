/**
 * Resgate de fidelidade aplica o benefício no agendamento UMA vez só.
 *
 * redeem_reward_safe (no banco) já aplica o desconto / troca o serviço no
 * agendamento e grava o valor aplicado no resgate, na mesma transação do
 * débito. A server function não pode reaplicar: antes, o desconto de 10%
 * virava 19% (R$ 100 → 90 na RPC → 81 no TS) e o valor aplicado do resgate era
 * sobrescrito pelo da 2ª aplicação. O mock da RPC faz o que a função do banco
 * faz (migração 20261124000000 / 20261124001800).
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { makeSupabaseMock } from "../setup/supabase-mock";

const LOJA = "3a674076-695b-4c1c-8350-96920ad25824";
const CLIENTE = "5e922af7-e7c2-4ec3-a2e9-8a6a881e79cb";
const AGENDAMENTO = "7b1c2d3e-4f50-4a61-8b72-9c83d4e5f601";
const RECOMPENSA = "8c2d3e4f-5061-4b72-8c83-9d94e5f60712";
const SERVICO_BRINDE = "9d3e4f50-6172-4c83-8d94-ae05f6071823";
const RESGATE = "ae4f5061-7283-4d94-8ea5-bf1607182934";

const estado = vi.hoisted(() => ({
  admin: null as null | ReturnType<typeof import("../setup/supabase-mock").makeSupabaseMock>,
}));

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
vi.mock("@/integrations/supabase/client.server", () => ({
  get supabaseAdmin() {
    return estado.admin;
  },
}));

import { redeemReward } from "@/lib/clientes/loyalty.functions";

type Recompensa = {
  kind: "discount" | "service" | "cashback";
  discount_pct: number | null;
  service_id: string | null;
  cost_cashback_cents: number;
};

function montar(recompensa: Recompensa) {
  const tabelas = {
    clients: [{ id: CLIENTE, shop_id: LOJA }],
    appointments: [
      {
        id: AGENDAMENTO,
        shop_id: LOJA,
        client_id: CLIENTE,
        price: 100,
        service_id: "serv-original",
      },
    ],
    loyalty_accounts: [
      { shop_id: LOJA, client_id: CLIENTE, points: 1000, cashback_cents: 5000, tier: "gold" },
    ],
    loyalty_rewards: [
      {
        id: RECOMPENSA,
        shop_id: LOJA,
        active: true,
        cost_points: 100,
        ...recompensa,
      },
    ],
    loyalty_redemptions: [] as Array<Record<string, unknown>>,
  };
  estado.admin = makeSupabaseMock(tabelas, {
    gravar: true,
    rpc: {
      // o que redeem_reward_safe faz no banco: aplica o benefício no
      // agendamento e grava o resgate com o valor aplicado
      redeem_reward_safe: (args) => {
        const a = args as { p_appointment_id?: string };
        const apt = tabelas.appointments[0];
        let aplicado = 0;
        if (a.p_appointment_id && recompensa.kind === "discount") {
          aplicado = Math.round(apt.price * (recompensa.discount_pct ?? 0));
          apt.price =
            Math.round(apt.price * (1 - (recompensa.discount_pct ?? 0) / 100) * 100) / 100;
        } else if (a.p_appointment_id && recompensa.kind === "service") {
          aplicado = Math.round(apt.price * 100);
          apt.service_id = recompensa.service_id ?? apt.service_id;
          apt.price = 0;
        } else if (recompensa.kind === "cashback") {
          aplicado = recompensa.cost_cashback_cents;
        }
        tabelas.loyalty_redemptions.push({
          id: RESGATE,
          shop_id: LOJA,
          applied_value_cents: aplicado,
        });
        return [
          {
            o_redemption_id: RESGATE,
            o_cost_points: 100,
            o_cost_cashback_cents: recompensa.cost_cashback_cents,
            o_kind: recompensa.kind,
            o_discount_pct: recompensa.discount_pct,
            o_service_id: recompensa.service_id,
            o_applied_value_cents: aplicado,
          },
        ];
      },
    },
  });
  const usuario = makeSupabaseMock({}, { rpc: { is_shop_member: () => true } });
  return { tabelas, contexto: { supabase: usuario, userId: "dona-1" } };
}

const resgatar = (contexto: unknown, comAgendamento = true) =>
  (redeemReward as unknown as (a: { data: unknown; context: unknown }) => Promise<unknown>)({
    data: {
      shopId: LOJA,
      clientId: CLIENTE,
      rewardId: RECOMPENSA,
      ...(comAgendamento ? { appointmentId: AGENDAMENTO } : {}),
    },
    context: contexto,
  });

describe("resgate de fidelidade: benefício aplicado uma vez", () => {
  it("a chave de idempotência do cliente chega à RPC (e sem chave, não vai)", async () => {
    const { contexto } = montar({
      kind: "cashback",
      discount_pct: null,
      service_id: null,
      cost_cashback_cents: 2500,
    });
    await (redeemReward as unknown as (a: { data: unknown; context: unknown }) => Promise<unknown>)(
      {
        data: {
          shopId: LOJA,
          clientId: CLIENTE,
          rewardId: RECOMPENSA,
          idempotencyKey: "intencao-0001",
        },
        context: contexto,
      },
    );
    await resgatar(contexto, false);
    const args = estado
      .admin!.chamadasRpc.filter((c) => c.nome === "redeem_reward_safe")
      .map((c) => (c.args as { p_idempotency_key?: string }).p_idempotency_key);
    expect(args).toEqual(["intencao-0001", undefined]);
  });

  it("banco ainda sem a migração (RPC antiga, PGRST202): falha fechada, sem repetir sem a chave", async () => {
    const { contexto, tabelas } = montar({
      kind: "cashback",
      discount_pct: null,
      service_id: null,
      cost_cashback_cents: 2500,
    });
    let chamadas = 0;
    estado.admin!.rpc = (() => {
      chamadas += 1;
      return Promise.resolve({
        data: null,
        error: { code: "PGRST202", message: "Could not find the function" },
      });
    }) as unknown as NonNullable<typeof estado.admin>["rpc"];
    await expect(
      (redeemReward as unknown as (a: { data: unknown; context: unknown }) => Promise<unknown>)({
        data: {
          shopId: LOJA,
          clientId: CLIENTE,
          rewardId: RECOMPENSA,
          idempotencyKey: "intencao-0009",
        },
        context: contexto,
      }),
    ).rejects.toThrow(/atualização do banco/);
    expect(chamadas).toBe(1);
    expect(tabelas.loyalty_redemptions).toHaveLength(0);
  });

  it("retry depois de o 1º resgate zerar o saldo e da recompensa desativada: a RPC decide (sem pré-checagem)", async () => {
    const { contexto, tabelas } = montar({
      kind: "cashback",
      discount_pct: null,
      service_id: null,
      cost_cashback_cents: 2500,
    });
    // o 1º resgate já levou tudo e a dona desativou a recompensa
    tabelas.loyalty_accounts[0].points = 0;
    tabelas.loyalty_accounts[0].cashback_cents = 0;
    (tabelas.loyalty_rewards[0] as { active: boolean }).active = false;
    expect(
      await (
        redeemReward as unknown as (a: { data: unknown; context: unknown }) => Promise<unknown>
      )({
        data: {
          shopId: LOJA,
          clientId: CLIENTE,
          rewardId: RECOMPENSA,
          idempotencyKey: "intencao-0011",
        },
        context: contexto,
      }),
    ).toMatchObject({ ok: true, redemptionId: RESGATE });
    expect(estado.admin!.chamadasRpc.map((c) => c.nome)).toEqual(["redeem_reward_safe"]);
  });

  it("outro erro da RPC com a chave NÃO repete (sem risco de débito duplo)", async () => {
    const { contexto } = montar({
      kind: "cashback",
      discount_pct: null,
      service_id: null,
      cost_cashback_cents: 2500,
    });
    let chamadas = 0;
    estado.admin!.rpc = (() => {
      chamadas += 1;
      return Promise.resolve({ data: null, error: { code: "57014", message: "timeout" } });
    }) as unknown as NonNullable<typeof estado.admin>["rpc"];
    await expect(
      (redeemReward as unknown as (a: { data: unknown; context: unknown }) => Promise<unknown>)({
        data: {
          shopId: LOJA,
          clientId: CLIENTE,
          rewardId: RECOMPENSA,
          idempotencyKey: "intencao-0010",
        },
        context: contexto,
      }),
    ).rejects.toMatchObject({ code: "57014" });
    expect(chamadas).toBe(1);
  });

  it("chave curta demais é recusada antes do banco", async () => {
    const { contexto } = montar({
      kind: "cashback",
      discount_pct: null,
      service_id: null,
      cost_cashback_cents: 2500,
    });
    await expect(
      (redeemReward as unknown as (a: { data: unknown; context: unknown }) => Promise<unknown>)({
        data: { shopId: LOJA, clientId: CLIENTE, rewardId: RECOMPENSA, idempotencyKey: "curta" },
        context: contexto,
      }),
    ).rejects.toThrow();
    expect(estado.admin!.chamadasRpc).toEqual([]);
  });

  beforeEach(() => {
    estado.admin = null;
  });

  it("desconto de 10% sobre R$ 100: o agendamento fica em R$ 90 (não R$ 81)", async () => {
    const { tabelas, contexto } = montar({
      kind: "discount",
      discount_pct: 10,
      service_id: null,
      cost_cashback_cents: 0,
    });
    expect(await resgatar(contexto)).toEqual({
      ok: true,
      redemptionId: RESGATE,
      appliedValueCents: 1000,
    });
    expect(tabelas.appointments[0].price).toBe(90);
    expect(tabelas.loyalty_redemptions[0].applied_value_cents).toBe(1000);
    // nada além da RPC mexe no agendamento
    expect(
      estado.admin!.chamadas.filter((c) => c.tabela === "appointments" && c.operacao === "update"),
    ).toEqual([]);
  });

  it("serviço de brinde: o valor aplicado devolvido é o da RPC (preço antes de zerar)", async () => {
    const { tabelas, contexto } = montar({
      kind: "service",
      discount_pct: null,
      service_id: SERVICO_BRINDE,
      cost_cashback_cents: 0,
    });
    expect(await resgatar(contexto)).toMatchObject({ ok: true, appliedValueCents: 10000 });
    expect(tabelas.appointments[0]).toMatchObject({ price: 0, service_id: SERVICO_BRINDE });
    expect(tabelas.loyalty_redemptions[0].applied_value_cents).toBe(10000);
  });

  it("cashback sem agendamento: o valor aplicado é o cashback da recompensa", async () => {
    const { tabelas, contexto } = montar({
      kind: "cashback",
      discount_pct: null,
      service_id: null,
      cost_cashback_cents: 2500,
    });
    expect(await resgatar(contexto, false)).toMatchObject({ ok: true, appliedValueCents: 2500 });
    expect(tabelas.appointments[0].price).toBe(100);
    expect(tabelas.loyalty_redemptions[0].applied_value_cents).toBe(2500);
  });
});
