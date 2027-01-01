/**
 * O que o servidor começa com a chave de serviço (que passa por cima da trava do banco) exige plano em dia
 * (20261124003409, R64): estoque manual, credencial da Meta, conexão do WhatsApp e do Google e cobrança de falta.
 * As funções rodam de verdade; só o banco e os provedores são simulados. Vencido recusa ANTES de gravar ou de falar com
 * o provedor, e "não consegui conferir" nunca diz que o plano venceu.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { makeSupabaseMock } from "../setup/supabase-mock";

const LOJA = "3a674076-695b-4c1c-8350-96920ad25824";
const PRO = "11111111-1111-4111-8111-111111111111";
const PRODUTO = "22222222-2222-4222-8222-222222222222";
const FALTA = "44444444-4444-4444-8444-444444444444";

const estado = vi.hoisted(() => ({
  banco: null as unknown as ReturnType<
    typeof import("../setup/supabase-mock").makeSupabaseMock
  > | null,
  provedor: vi.fn(async () => ({ state: "CONNECTED", instanceName: "x", qrCode: null })),
}));

vi.mock("@tanstack/react-start", () => ({
  createServerFn: () => {
    let validar: (d: unknown) => unknown = (d) => d;
    const b = {
      middleware: () => b,
      validator: (v: unknown) => {
        validar =
          typeof v === "function"
            ? (v as (d: unknown) => unknown)
            : (d) => (v as { parse: (d: unknown) => unknown }).parse(d);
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
vi.mock("@tanstack/react-start/server", () => ({ setCookie: vi.fn() }));
vi.mock("@/integrations/supabase/auth-middleware", () => ({
  requireSupabaseAuth: {},
  requireSupabaseAuthOuSuporte: {},
}));
vi.mock("@/lib/conta/confirmacao", () => ({ requireConfirmacao: {} }));
vi.mock("@/integrations/supabase/client.server", () => ({
  get supabaseAdmin() {
    return estado.banco;
  },
}));
vi.mock("@/lib/infra/logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
vi.mock("@/lib/atendimento/evolution.server", () => ({
  evolutionConfigurada: () => true,
  EVOLUTION_NAO_CONFIGURADA: "sem configuração",
}));
vi.mock("@/lib/atendimento/whatsapp.server", () => ({
  createEvolutionInstance: estado.provedor,
  refreshEvolutionQr: estado.provedor,
}));
vi.mock("@/lib/atendimento/posse-do-numero-meta.server", async (original) => ({
  ...(await original<typeof import("@/lib/atendimento/posse-do-numero-meta.server")>()),
  provarPosseDoNumeroMeta: estado.provedor,
}));
vi.mock("@/lib/quest/google-calendar-api.server", async (original) => ({
  ...(await original<typeof import("@/lib/quest/google-calendar-api.server")>()),
  iniciarOAuthGoogle: estado.provedor,
}));
vi.mock("@/lib/financeiro/stripe.server", () => ({
  ambienteStripe: () => "sandbox",
  getStripeErrorMessage: () => "erro",
  createStripeClient: estado.provedor,
}));

import { evolutionConnect } from "@/lib/atendimento/evolution.functions";
import { updateMetaCredentials } from "@/lib/atendimento/whatsapp-hub.functions";
import { AVISO_CONTA_SO_LEITURA } from "@/lib/comum/mensagem-de-erro";
import { chargeNoShowEvent, FALTA_SEM_COBRANCA } from "@/lib/financeiro/revenue-charges.functions";
import { getGoogleAuthUrl } from "@/lib/google/google-calendar.functions";
import { recordStockMovement } from "@/lib/loja/inventory-core.functions";
import { planoEmDia, PLANO_SEM_CONFERIR } from "@/lib/loja/plano-em-dia.server";

function montar(plano: () => unknown) {
  estado.banco = makeSupabaseMock(
    {
      shops: [{ id: LOJA, whatsapp_instance_name: null }],
      products: [{ id: PRODUTO, shop_id: LOJA }],
      professionals: [{ id: PRO, shop_id: LOJA, user_id: "u1" }],
      integration_providers: [],
      barber_no_show_events: [
        {
          id: FALTA,
          shop_id: LOJA,
          client_id: "c1",
          charge_amount: 30,
          charge_status: "registered",
        },
      ],
    },
    {
      gravar: true,
      rpc: {
        dz23_plan_state: plano,
        is_shop_primary_owner: () => true,
        is_shop_owner: () => true,
        can_manage_inventory: () => true,
        brizu_gerencia_da_loja: () => true,
        record_stock_movement: () => [{ movement_id: "m1", balance: 1 }],
      },
    },
  );
}

type Fn = (a: { data: unknown; context: unknown }) => Promise<unknown>;
const chamar = (fn: unknown, data: unknown) =>
  (fn as Fn)({ data, context: { userId: "u1", supabase: estado.banco } });

const PORTAS: Array<[string, unknown, unknown]> = [
  [
    "movimentar estoque",
    recordStockMovement,
    { shopId: LOJA, productId: PRODUTO, kind: "in", quantity: 1, idempotencyKey: "chave-prova-1" },
  ],
  ["credencial da Meta", updateMetaCredentials, { shopId: LOJA, phoneNumberId: "12345" }],
  ["conectar o WhatsApp", evolutionConnect, { shopId: LOJA }],
  ["conectar o Google", getGoogleAuthUrl, { professionalId: PRO, origin: "https://brizu.app" }],
];

const gravou = () => ({
  provedor: estado.provedor.mock.calls.length,
  estoque: estado.banco!.chamadasRpc.filter((c) => c.nome === "record_stock_movement").length,
});

beforeEach(() => estado.provedor.mockClear());

describe.each(PORTAS)("%s", (_nome, fn, data) => {
  it("plano vencido: recusa com o que fazer, sem gravar nem falar com o provedor", async () => {
    montar(() => [{ access: "RESTRICTED" }]);
    await expect(chamar(fn, data)).rejects.toThrow(AVISO_CONTA_SO_LEITURA);
    expect(gravou()).toEqual({ provedor: 0, estoque: 0 });
  });

  it.each([
    ["erro do banco", () => ({ data: null, error: { code: "57014", message: "timeout" } })],
    ["resposta vazia", () => []],
  ])("%s: recusa pedindo para tentar de novo, sem dizer que venceu", async (_caso, plano) => {
    montar(plano);
    await expect(chamar(fn, data)).rejects.toThrow(PLANO_SEM_CONFERIR);
    expect(gravou()).toEqual({ provedor: 0, estoque: 0 });
  });

  it.each(["FULL", "TRIAL", "GRACE"])("%s: passa da conferência do plano", async (access) => {
    montar(() => [{ access }]);
    const erro = await chamar(fn, data).then(
      () => "",
      (e: Error) => e.message,
    );
    expect(erro).not.toContain(AVISO_CONTA_SO_LEITURA);
    expect(erro).not.toContain(PLANO_SEM_CONFERIR);
  });
});

describe("cobrar a falta no cartão", () => {
  it.each([
    ["vencido", () => [{ access: "RESTRICTED" }], FALTA_SEM_COBRANCA, "PLANO_VENCIDO"],
    ["sem conferir", () => [], PLANO_SEM_CONFERIR, "PLANO_SEM_CONFERIR"],
  ])("%s: diz o que fazer, sem chegar à Stripe", async (_caso, plano, error, codigo) => {
    montar(plano);
    await expect(chamar(chargeNoShowEvent, { eventId: FALTA })).resolves.toEqual({ error, codigo });
    expect(estado.provedor).not.toHaveBeenCalled();
  });
});

it("acesso desconhecido não libera", async () => {
  montar(() => [{ access: "OUTRO" }]);
  await expect(planoEmDia(LOJA)).resolves.toBe(false);
});
