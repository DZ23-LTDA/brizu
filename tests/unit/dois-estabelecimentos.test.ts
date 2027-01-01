/**
 * R64, item 12: a varredura das portas (portas-do-servidor.test.ts) não prova que a loja conferida é a loja da
 * linha gravada. Aqui, para as portas que recebem o identificador de uma linha e gravam com a chave de serviço,
 * quem manda no estabelecimento B pede sobre uma linha do A. Três provas por porta:
 *  - o ataque é recusado e nada muda no banco, na Stripe nem no WhatsApp;
 *  - quem manda no A faz o mesmo pedido e ele acontece (o pedido do ataque estava bem formado);
 *  - se o banco dissesse "sim" ao atacante, o pedido aconteceria: é a conferência que segura, e não outra coisa.
 * As rotas do Google Agenda têm a mesma prova em tests/integration/google-rotas-quem-conecta.test.ts.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { makeSupabaseMock } from "../setup/supabase-mock";

const m = vi.hoisted(() => ({ banco: null as unknown, fora: vi.fn() }));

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
    return m.banco;
  },
}));
vi.mock("@/lib/atendimento/evolution.server", () => ({
  sendTextForShop: async (loja: string) => {
    m.fora("whatsapp", loja);
    return { sent: true };
  },
}));
vi.mock("@/lib/financeiro/stripe.server", () => ({
  ambienteStripe: () => "sandbox",
  getStripeErrorMessage: () => "erro",
  createStripeClient: () => ({
    customers: {
      create: async () => {
        m.fora("customer");
        return { id: "cus_novo" };
      },
      retrieve: async (id: string) => ({
        id,
        metadata: { dz23_client_id: COM_CADASTRO, dz23_shop_id: LOJA_A },
      }),
    },
    paymentMethods: {
      retrieve: async () => {
        m.fora("cartao");
        return { customer: "cus_a" };
      },
    },
    setupIntents: {
      create: async () => {
        m.fora("setup");
        return { id: "seti_1", client_secret: "sintetico" };
      },
    },
  }),
}));

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const LOJA_A = id(1);
const LOJA_B = id(2);
const GERENTE_A = id(11);
const GERENTE_B = id(12);
const SEM_CADASTRO = id(21);
const COM_CADASTRO = id(22);
const FALTA = id(31);
const ATENDIMENTO = id(41);
const RECOMENDACAO = id(51);

/** Quem manda em qual estabelecimento; `sempreSim` é o banco sem conferência. */
function montar(sempreSim: boolean) {
  const manda = (args: unknown) => {
    const a = args as { _shop_id: string; _user_id: string };
    return (
      sempreSim ||
      (a._shop_id === LOJA_A && a._user_id === GERENTE_A) ||
      (a._shop_id === LOJA_B && a._user_id === GERENTE_B)
    );
  };
  return makeSupabaseMock(
    {
      clients: [
        { id: SEM_CADASTRO, shop_id: LOJA_A, name: "Cliente A", stripe_customer_id: null },
        {
          id: COM_CADASTRO,
          shop_id: LOJA_A,
          name: "Cliente A2",
          stripe_customer_id: "cus_a",
          default_payment_method_id: null,
        },
      ],
      barber_no_show_events: [
        {
          id: FALTA,
          shop_id: LOJA_A,
          client_id: COM_CADASTRO,
          charge_amount: 0,
          charge_status: "registered",
        },
      ],
      appointments: [
        {
          id: ATENDIMENTO,
          shop_id: LOJA_A,
          status: "completed",
          starts_at: "2026-12-20T15:00:00Z",
          survey_sent_at: null,
          client_id: COM_CADASTRO,
          clients: { name: "Cliente A2", phone: "11987654321" },
          shops: { name: "Estabelecimento A" },
        },
      ],
      sofia_action_recommendations: [
        {
          id: RECOMENDACAO,
          shop_id: LOJA_A,
          status: "recommended",
          created_at: "2026-12-20T15:00:00Z",
        },
      ],
      sofia_action_review_log: [],
    },
    {
      gravar: true,
      rpc: {
        brizu_gerencia_da_loja: manda,
        brizu_operador_da_agenda: manda,
        brizu_profissional_do_atendimento: () => false,
        is_shop_staff: manda,
        has_role: () => false,
        dz23_plan_state: () => [{ access: "FULL" }],
      },
    },
  );
}

type Banco = ReturnType<typeof montar>;
type Porta = {
  chamar: (usuario: string, banco: Banco) => Promise<unknown>;
  linha: (banco: Banco) => unknown;
  /** o que a linha passa a ter quando o pedido acontece */
  aconteceu: Record<string, unknown>;
  fora: string[];
};

const chamarFn = (fn: unknown, data: unknown, userId: string, supabase: Banco) =>
  (fn as (a: unknown) => Promise<unknown>)({ data, context: { userId, supabase, claims: {} } });
const linhaDe = (tabela: string, qual: string) => (b: Banco) =>
  b.tabelas[tabela]!.find((l) => l.id === qual);

const PORTAS: Record<string, Porta> = {
  "cadastrar o cartão do cliente": {
    chamar: async (u, b) => {
      const { setupClientPaymentMethod } =
        await import("@/lib/financeiro/revenue-charges.functions");
      return chamarFn(setupClientPaymentMethod, { clientId: SEM_CADASTRO }, u, b);
    },
    linha: linhaDe("clients", SEM_CADASTRO),
    aconteceu: { stripe_customer_id: "cus_novo" },
    fora: ["customer", "setup"],
  },
  "guardar o cartão do cliente": {
    chamar: async (u, b) => {
      const { attachClientPaymentMethod } =
        await import("@/lib/financeiro/revenue-charges.functions");
      return chamarFn(
        attachClientPaymentMethod,
        { clientId: COM_CADASTRO, paymentMethodId: "pm_sintetico" },
        u,
        b,
      );
    },
    linha: linhaDe("clients", COM_CADASTRO),
    aconteceu: { default_payment_method_id: "pm_sintetico" },
    fora: ["cartao"],
  },
  // valor zero: a falta é dispensada ali mesmo, sem chegar à Stripe
  "cobrar a falta": {
    chamar: async (u, b) => {
      const { chargeNoShowEvent } = await import("@/lib/financeiro/revenue-charges.functions");
      return chamarFn(chargeNoShowEvent, { eventId: FALTA }, u, b);
    },
    linha: linhaDe("barber_no_show_events", FALTA),
    aconteceu: { charge_status: "waived" },
    fora: [],
  },
  "pedir a avaliação do atendimento": {
    chamar: async (u, b) => {
      const { sendPostServiceSurvey } = await import("@/lib/barber-notifications.functions");
      return chamarFn(sendPostServiceSurvey, { appointmentId: ATENDIMENTO }, u, b).catch(
        (e: Error) => ({ error: e.message }),
      );
    },
    linha: linhaDe("appointments", ATENDIMENTO),
    aconteceu: { survey_sent_at: expect.any(String) },
    fora: ["whatsapp"],
  },
  "encerrar a recomendação da Sofia": {
    chamar: async (u, b) => {
      const { reviewRecommendation } = await import("@/lib/sofia/sofia-action-review.server");
      return reviewRecommendation({
        recommendationId: RECOMENDACAO,
        newStatus: "completed",
        reviewerUserId: u,
        authClient: b as never,
        reviewerClaims: {},
      });
    },
    linha: linhaDe("sofia_action_recommendations", RECOMENDACAO),
    aconteceu: { status: "completed" },
    fora: [],
  },
};

beforeEach(() => m.fora.mockClear());
const saiuPara = () => m.fora.mock.calls.map((c) => c[0]);

describe.each(Object.entries(PORTAS))("%s", (_nome, porta) => {
  const pedir = async (usuario: string, sempreSim = false) => {
    const banco = montar(sempreSim);
    m.banco = banco;
    const antes = structuredClone(porta.linha(banco));
    const resposta = await porta.chamar(usuario, banco);
    return { banco, antes, resposta };
  };

  it("quem manda em outro estabelecimento é recusado e nada muda", async () => {
    const { banco, antes, resposta } = await pedir(GERENTE_B);
    expect(JSON.stringify(resposta)).toMatch(/SO_GERENCIA|forbidden/);
    expect(porta.linha(banco)).toEqual(antes);
    expect(banco.chamadas.filter((c) => c.operacao !== "select")).toEqual([]);
    expect(saiuPara()).toEqual([]);
  });

  it("quem manda neste estabelecimento faz o mesmo pedido e ele acontece", async () => {
    const { banco } = await pedir(GERENTE_A);
    expect(porta.linha(banco)).toMatchObject(porta.aconteceu);
    expect(saiuPara()).toEqual(porta.fora);
  });

  it("contraprova: sem a conferência, o ataque aconteceria", async () => {
    const { banco } = await pedir(GERENTE_B, true);
    expect(porta.linha(banco)).toMatchObject(porta.aconteceu);
  });
});
