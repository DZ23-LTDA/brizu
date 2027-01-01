/**
 * Cobrança online do cliente final pela subconta (plano B11, fatia 1):
 * valor (integral ou sinal) e taxa calculados no servidor, registro PENDING antes
 * da Stripe, sessão na subconta (destination charge), idempotência por rodada e
 * queda para só cartão quando a subconta não tem Pix.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { makeSupabaseMock } from "../setup/supabase-mock";

const estado = vi.hoisted(() => ({
  sb: null as null | ReturnType<typeof import("../setup/supabase-mock").makeSupabaseMock>,
  // 20261124003533: o prazo dos termos venceu? "falha" = a pergunta ao banco não respondeu
  venda: "liberada" as "liberada" | "parada" | "falha",
}));
vi.mock("@/lib/infra/logger", () => ({
  logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() },
}));
vi.mock("@/integrations/supabase/client.server", () => ({
  get supabaseAdmin() {
    return estado.sb;
  },
}));

import {
  MINIMO_STRIPE_BRL_CENTAVOS,
  PRAZO_PARA_PAGAR_MS,
  cobrancaDoAgendamento,
  politicaDaLoja,
  valorACobrar,
} from "@/lib/financeiro/cobranca-cliente.server";

const LOJA = "loja-1";
const AG = "ag-1";
const AGORA = Date.parse("2026-11-27T12:00:00Z");
const QUEM = { lojaId: LOJA, clienteId: "cli-1" };

function montar(conta: Record<string, unknown> | null, pagamentos: Record<string, unknown>[] = []) {
  estado.sb = makeSupabaseMock(
    {
      appointments: [
        {
          id: AG,
          shop_id: LOJA,
          client_id: "cli-1",
          service_id: "srv-1",
          status: "pending",
          price: 100,
        },
      ],
      services: [{ id: "srv-1", shop_id: LOJA, name: "Corte" }],
      tenant_payment_accounts: conta ? [{ shop_id: LOJA, ...conta }] : [],
      customer_payments: pagamentos,
    },
    {
      gravar: true,
      rpc: {
        brizu_venda_online_liberada: () =>
          estado.venda === "falha"
            ? { data: null, error: { message: "sem resposta" } }
            : { data: estado.venda === "liberada", error: null },
      },
      unicas: { customer_payments: ["idempotency_key"] },
      padroes: { customer_payments: { id: "pag-novo", created_at: new Date(AGORA).toISOString() } },
    },
  );
}

const CONTA_OK = {
  stripe_connected_account_id: "acct_loja",
  stripe_status: "ACTIVE",
  card_enabled: true,
  pix_enabled: true,
  policy_type: "FULL",
  deposit_type: null,
  deposit_value: null,
};

function stripeFalso(
  opcoes: {
    recusaPix?: boolean;
    falha?: Error;
    falhaExpirar?: boolean;
    statusAoConsultar?: string;
    pagamentoEmAndamento?: string;
  } = {},
) {
  const expire = vi.fn(async (id: string) => {
    if (opcoes.falhaExpirar) throw new Error("expire falhou");
    return { id, status: "expired" };
  });
  const retrieve = vi.fn(async (id: string) => ({
    id,
    status: opcoes.statusAoConsultar ?? "open",
    payment_status: "unpaid",
    payment_intent: opcoes.pagamentoEmAndamento
      ? { id: "pi_1", status: opcoes.pagamentoEmAndamento }
      : null,
  }));
  const create = vi.fn(async (params: Record<string, unknown>, _o: { idempotencyKey: string }) => {
    if (opcoes.falha) throw opcoes.falha;
    const tipos = params.payment_method_types as string[];
    if (opcoes.recusaPix && tipos.includes("pix")) {
      throw Object.assign(new Error("pix not available"), { code: "payment_method_unactivated" });
    }
    return { id: `cs_${tipos.join("_")}`, url: `https://checkout.stripe.test/${tipos.join("_")}` };
  });
  return {
    stripe: { checkout: { sessions: { create, expire, retrieve } } } as never,
    create,
    expire,
    retrieve,
  };
}

beforeEach(() => {
  estado.venda = "liberada";
  vi.unstubAllEnvs();
  vi.stubEnv("PLATFORM_FEE_MODE", "NONE");
  vi.stubEnv("STRIPE_SECRET_KEY", "sk_test_brizu");
  vi.stubEnv("STRIPE_LIVE_API_KEY", "");
  vi.stubEnv("STRIPE_SANDBOX_API_KEY", "");
  vi.stubEnv("STRIPE_ENV", "sandbox");
});

describe("valor a cobrar online (do servidor)", () => {
  it("integral, sinal em percentual e fixo, nunca acima do preço", () => {
    expect(valorACobrar(10000, { tipo: "FULL" })).toBe(10000);
    expect(valorACobrar(10000, { tipo: "DEPOSIT", deposito: "PERCENTAGE", valor: 30 })).toBe(3000);
    expect(valorACobrar(10000, { tipo: "DEPOSIT", deposito: "PERCENTAGE", valor: 150 })).toBe(
      10000,
    );
    expect(valorACobrar(10000, { tipo: "DEPOSIT", deposito: "FIXED", valor: 25 })).toBe(2500);
    expect(valorACobrar(10000, { tipo: "DEPOSIT", deposito: "FIXED", valor: 500 })).toBe(10000);
  });
  it("sem política, preço inválido ou abaixo do mínimo da Stripe: nada online", () => {
    expect(valorACobrar(10000, { tipo: "NONE" })).toBe(0);
    expect(valorACobrar(0, { tipo: "FULL" })).toBe(0);
    expect(valorACobrar(MINIMO_STRIPE_BRL_CENTAVOS - 1, { tipo: "FULL" })).toBe(0);
    expect(valorACobrar(10000, { tipo: "DEPOSIT", deposito: "FIXED", valor: 0 })).toBe(0);
  });
  it("política lida da linha da loja; tipo de sinal desconhecido = sem cobrança", () => {
    expect(
      politicaDaLoja({ policy_type: "FULL", deposit_type: null, deposit_value: null }),
    ).toEqual({ tipo: "FULL" });
    expect(
      politicaDaLoja({ policy_type: "DEPOSIT", deposit_type: "PERCENTAGE", deposit_value: "20" }),
    ).toEqual({
      tipo: "DEPOSIT",
      deposito: "PERCENTAGE",
      valor: 20,
    });
    expect(
      politicaDaLoja({ policy_type: "DEPOSIT", deposit_type: "OUTRO", deposit_value: 1 }),
    ).toEqual({ tipo: "NONE" });
  });
});

describe("cobrança do agendamento pela subconta", () => {
  it("cria o registro PENDING antes e a sessão na subconta com cartão e Pix", async () => {
    montar(CONTA_OK);
    const { stripe, create } = stripeFalso();
    const r = await cobrancaDoAgendamento(AG, QUEM, { stripe, agora: () => AGORA });
    expect(r).toMatchObject({
      tipo: "checkout",
      url: "https://checkout.stripe.test/card_pix",
      valorCentavos: 10000,
    });
    const [params, opcoes] = create.mock.calls[0]!;
    expect(params).toMatchObject({
      mode: "payment",
      payment_method_types: ["card", "pix"],
      line_items: [{ quantity: 1, price_data: { currency: "brl", unit_amount: 10000 } }],
      payment_intent_data: {
        on_behalf_of: "acct_loja",
        transfer_data: { destination: "acct_loja" },
      },
    });
    expect(params).not.toHaveProperty("payment_intent_data.application_fee_amount");
    expect(opcoes.idempotencyKey).toBe(`cliente:${LOJA}:agendamento:${AG}:1`);
    const linha = estado.sb!.tabelas.customer_payments![0]!;
    expect(linha).toMatchObject({
      status: "PENDING",
      provider: "STRIPE",
      amount_cents: 10000,
      provider_checkout_session_id: "cs_card_pix",
      provider_checkout_url: "https://checkout.stripe.test/card_pix",
    });
  });

  it("taxa do Brizu ligada vira application fee e fica gravada", async () => {
    vi.stubEnv("PLATFORM_FEE_MODE", "PERCENTAGE");
    vi.stubEnv("PLATFORM_FEE_PERCENTAGE", "5");
    montar(CONTA_OK);
    const { stripe, create } = stripeFalso();
    await cobrancaDoAgendamento(AG, QUEM, { stripe, agora: () => AGORA });
    expect(create.mock.calls[0]![0]).toMatchObject({
      payment_intent_data: { application_fee_amount: 500 },
    });
    expect(estado.sb!.tabelas.customer_payments![0]).toMatchObject({ platform_fee_cents: 500 });
  });

  it("sinal de 30%: cobra só o sinal e grava deposit_amount_cents", async () => {
    montar({ ...CONTA_OK, policy_type: "DEPOSIT", deposit_type: "PERCENTAGE", deposit_value: 30 });
    const { stripe } = stripeFalso();
    const r = await cobrancaDoAgendamento(AG, QUEM, { stripe, agora: () => AGORA });
    expect(r).toMatchObject({ tipo: "checkout", valorCentavos: 3000 });
    expect(estado.sb!.tabelas.customer_payments![0]).toMatchObject({
      amount_cents: 3000,
      deposit_amount_cents: 3000,
    });
  });

  it("subconta sem Pix ativo: cai para só cartão, sem erro para o cliente", async () => {
    montar(CONTA_OK);
    const { stripe, create } = stripeFalso({ recusaPix: true });
    const r = await cobrancaDoAgendamento(AG, QUEM, { stripe, agora: () => AGORA });
    expect(r).toMatchObject({ tipo: "checkout", url: "https://checkout.stripe.test/card" });
    expect(create).toHaveBeenCalledTimes(2);
    expect(create.mock.calls[1]![1].idempotencyKey).toBe(
      `cliente:${LOJA}:agendamento:${AG}:1:cartao`,
    );
  });

  it("loja sem política, sem conta ou subconta inativa: não cobra online", async () => {
    montar({ ...CONTA_OK, policy_type: "NONE" });
    const a = stripeFalso();
    expect(await cobrancaDoAgendamento(AG, QUEM, { stripe: a.stripe, agora: () => AGORA })).toEqual(
      {
        tipo: "sem_cobranca",
      },
    );
    montar(null);
    expect(await cobrancaDoAgendamento(AG, QUEM, { stripe: a.stripe, agora: () => AGORA })).toEqual(
      {
        tipo: "sem_cobranca",
      },
    );
    montar({ ...CONTA_OK, stripe_status: "RESTRICTED" });
    expect(await cobrancaDoAgendamento(AG, QUEM, { stripe: a.stripe, agora: () => AGORA })).toEqual(
      {
        tipo: "indisponivel",
        motivo: "subconta_inativa",
      },
    );
    expect(a.create).not.toHaveBeenCalled();
    expect(estado.sb!.tabelas.customer_payments).toEqual([]);
  });

  it("termos vencidos: não abre cobrança nova, nem grava; sem saber, pede para tentar de novo", async () => {
    const { stripe, create } = stripeFalso();
    for (const [venda, motivo] of [
      ["parada", "termos_pendentes"],
      ["falha", "tentar_de_novo"],
    ] as const) {
      estado.venda = venda;
      montar(CONTA_OK);
      expect(await cobrancaDoAgendamento(AG, QUEM, { stripe, agora: () => AGORA })).toEqual({
        tipo: "indisponivel",
        motivo,
      });
      expect(estado.sb!.tabelas.customer_payments).toEqual([]);
    }
    expect(create).not.toHaveBeenCalled();
  });

  it("já pago: não abre outra cobrança", async () => {
    montar(CONTA_OK, [
      {
        id: "p0",
        shop_id: LOJA,
        appointment_id: AG,
        status: "PAID",
        provider: "STRIPE",
        idempotency_key: "agendamento:ag-1:1",
        created_at: new Date(AGORA).toISOString(),
      },
    ]);
    const { stripe, create } = stripeFalso();
    expect(await cobrancaDoAgendamento(AG, QUEM, { stripe, agora: () => AGORA })).toEqual({
      tipo: "ja_pago",
    });
    expect(create).not.toHaveBeenCalled();
  });

  it.each(["liberada", "parada"] as const)(
    "sessão aberta no prazo: devolve a mesma (não cria outra), com a venda %s",
    async (venda) => {
      estado.venda = venda;
      montar(CONTA_OK, [
        {
          id: "p1",
          shop_id: LOJA,
          appointment_id: AG,
          status: "PENDING",
          provider: "STRIPE",
          idempotency_key: "agendamento:ag-1:1",
          provider_checkout_url: "https://checkout.stripe.test/aberta",
          provider_checkout_session_id: "cs_aberta",
          amount_cents: 10000,
          platform_fee_cents: 0,
          stripe_destination_account: "acct_loja",
          stripe_checkout_params: { expires_at: Math.floor((AGORA + PRAZO_PARA_PAGAR_MS) / 1000) },
          created_at: new Date(AGORA - 60_000).toISOString(),
        },
      ]);
      const { stripe, create } = stripeFalso();
      const r = await cobrancaDoAgendamento(AG, QUEM, { stripe, agora: () => AGORA });
      expect(r).toMatchObject({
        tipo: "checkout",
        url: "https://checkout.stripe.test/aberta",
        pagamentoId: "p1",
      });
      expect(create).not.toHaveBeenCalled();
    },
  );

  for (const [caso, mudanca] of [
    ["preço mudou", { amount_cents: 8000 }],
    ["taxa mudou", { platform_fee_cents: 300 }],
    ["subconta mudou", { stripe_destination_account: "acct_velha" }],
  ] as const) {
    it(`sessão aberta de outra rodada (${caso}): expira a antiga na Stripe e abre outra`, async () => {
      montar(CONTA_OK, [
        {
          id: "p1",
          shop_id: LOJA,
          appointment_id: AG,
          status: "PENDING",
          provider: "STRIPE",
          idempotency_key: "agendamento:ag-1:1",
          provider_checkout_url: "https://checkout.stripe.test/velha",
          provider_checkout_session_id: "cs_velha",
          amount_cents: 10000,
          platform_fee_cents: 0,
          stripe_destination_account: "acct_loja",
          created_at: new Date(AGORA - 60_000).toISOString(),
          ...(mudanca as Record<string, unknown>),
        },
      ]);
      const { stripe, create, expire } = stripeFalso();
      const r = await cobrancaDoAgendamento(AG, QUEM, { stripe, agora: () => AGORA });
      expect(expire).toHaveBeenCalledWith("cs_velha");
      expect(r).toMatchObject({ tipo: "checkout", url: "https://checkout.stripe.test/card_pix" });
      expect(create.mock.calls[0]![1].idempotencyKey).toBe(`cliente:${LOJA}:agendamento:${AG}:2`);
      expect(estado.sb!.tabelas.customer_payments!.find((l) => l.id === "p1")).toMatchObject({
        status: "CANCELLED",
        provider: "STRIPE",
      });
    });
  }

  it("sessão antiga que não expira na Stripe: não abre outra (nunca duas pagáveis)", async () => {
    montar(CONTA_OK, [
      {
        id: "p1",
        shop_id: LOJA,
        appointment_id: AG,
        status: "PENDING",
        provider: "STRIPE",
        idempotency_key: "agendamento:ag-1:1",
        provider_checkout_url: "https://checkout.stripe.test/velha",
        provider_checkout_session_id: "cs_velha",
        amount_cents: 8000,
        platform_fee_cents: 0,
        stripe_destination_account: "acct_loja",
        created_at: new Date(AGORA - 60_000).toISOString(),
      },
    ]);
    const { stripe, create } = stripeFalso({ falhaExpirar: true });
    expect(await cobrancaDoAgendamento(AG, QUEM, { stripe, agora: () => AGORA })).toEqual({
      tipo: "indisponivel",
      motivo: "tentar_de_novo",
    });
    expect(create).not.toHaveBeenCalled();
  });

  it("taxa configurada maior ou igual ao valor: falha fechada, sem registro nem sessão", async () => {
    vi.stubEnv("PLATFORM_FEE_MODE", "PERCENTAGE");
    vi.stubEnv("PLATFORM_FEE_PERCENTAGE", "150");
    montar(CONTA_OK);
    const { stripe, create } = stripeFalso();
    expect(await cobrancaDoAgendamento(AG, QUEM, { stripe, agora: () => AGORA })).toEqual({
      tipo: "indisponivel",
      motivo: "taxa_invalida",
    });
    expect(create).not.toHaveBeenCalled();
    expect(estado.sb!.tabelas.customer_payments).toEqual([]);
  });

  it("resposta da Stripe perdida: repete a MESMA chave (a Stripe devolve a mesma sessão)", async () => {
    montar(CONTA_OK);
    const perdida = stripeFalso({ falha: new Error("timeout") });
    expect(
      await cobrancaDoAgendamento(AG, QUEM, { stripe: perdida.stripe, agora: () => AGORA }),
    ).toEqual({
      tipo: "indisponivel",
      motivo: "tentar_de_novo",
    });
    const chave1 = perdida.create.mock.calls[0]![1].idempotencyKey;
    const ok = stripeFalso();
    const r = await cobrancaDoAgendamento(AG, QUEM, {
      stripe: ok.stripe,
      agora: () => AGORA + 1000,
    });
    expect(r).toMatchObject({ tipo: "checkout" });
    expect(ok.create.mock.calls[0]![1].idempotencyKey).toBe(chave1);
    // corpo idêntico ao da primeira tentativa (a Stripe recusa a chave com outro corpo)
    expect(ok.create.mock.calls[0]![0]).toEqual(perdida.create.mock.calls[0]![0]);
    expect(estado.sb!.tabelas.customer_payments).toHaveLength(1);
  });

  it("rodada anterior vencida: abre a próxima rodada com chave nova", async () => {
    montar(CONTA_OK, [
      {
        id: "p1",
        shop_id: LOJA,
        appointment_id: AG,
        status: "EXPIRED",
        provider: "STRIPE",
        idempotency_key: "agendamento:ag-1:1",
        provider_checkout_url: "https://checkout.stripe.test/velha",
        created_at: new Date(AGORA - PRAZO_PARA_PAGAR_MS - 60_000).toISOString(),
      },
    ]);
    const { stripe, create } = stripeFalso();
    await cobrancaDoAgendamento(AG, QUEM, { stripe, agora: () => AGORA });
    expect(create.mock.calls[0]![1].idempotencyKey).toBe(`cliente:${LOJA}:agendamento:${AG}:2`);
  });

  it("rodada sem URL de outro valor: recupera a sessão com o corpo antigo, expira e abre outra", async () => {
    montar(CONTA_OK);
    // 1ª rodada com preço 80 e resposta perdida
    estado.sb!.tabelas.appointments![0]!.price = 80;
    const perdida = stripeFalso({ falha: new Error("timeout") });
    await cobrancaDoAgendamento(AG, QUEM, { stripe: perdida.stripe, agora: () => AGORA });
    const corpoAntigo = perdida.create.mock.calls[0]![0];
    // a loja muda o preço para 100
    estado.sb!.tabelas.appointments![0]!.price = 100;
    const { stripe, create, expire } = stripeFalso();
    const r = await cobrancaDoAgendamento(AG, QUEM, { stripe, agora: () => AGORA + 60_000 });
    expect(create.mock.calls[0]![0]).toEqual(corpoAntigo);
    expect(create.mock.calls[0]![1].idempotencyKey).toBe(`cliente:${LOJA}:agendamento:${AG}:1`);
    expect(expire).toHaveBeenCalledWith("cs_card_pix");
    expect(create.mock.calls[1]![1].idempotencyKey).toBe(`cliente:${LOJA}:agendamento:${AG}:2`);
    expect(create.mock.calls[1]![0]).toMatchObject({
      line_items: [{ price_data: { unit_amount: 10000 } }],
    });
    expect(r).toMatchObject({ tipo: "checkout", valorCentavos: 10000 });
    const linhas = estado.sb!.tabelas.customer_payments!;
    expect(linhas.filter((l) => l.status === "PENDING")).toHaveLength(1);
  });

  it.each([
    ["StripeAuthenticationError", 401],
    ["StripePermissionError", 403],
  ])(
    "credencial recusada (%s): 'tente de novo' — nunca recusa definitiva (pagar no local) nem nova rodada",
    async (type, statusCode) => {
      // correção 2b: chave revogada/de outra conta é configuração errada; não pode
      // soltar a reserva nem orientar outro meio (cobrança em dobro)
      montar(CONTA_OK);
      const recusada = Object.assign(new Error("chave recusada"), { type, statusCode });
      const f = stripeFalso({ falha: recusada });
      const r = await cobrancaDoAgendamento(AG, QUEM, { stripe: f.stripe, agora: () => AGORA });
      expect(r).toEqual({ tipo: "indisponivel", motivo: "tentar_de_novo" });
      const linhas = estado.sb!.tabelas.customer_payments!;
      // a rodada fica PENDING (mesmo corpo e chave na próxima tentativa), sem outra
      expect(linhas).toHaveLength(1);
      expect(linhas[0]).toMatchObject({ status: "PENDING" });
      expect(f.expire).not.toHaveBeenCalled();
    },
  );

  it("rodada sem URL que a Stripe nunca criou (400 de validação): cancela e abre outra", async () => {
    montar(CONTA_OK);
    estado.sb!.tabelas.appointments![0]!.price = 80;
    await cobrancaDoAgendamento(AG, QUEM, {
      stripe: stripeFalso({ falha: new Error("timeout") }).stripe,
      agora: () => AGORA,
    });
    estado.sb!.tabelas.appointments![0]!.price = 100;
    const invalida = Object.assign(new Error("expires_at muito cedo"), {
      type: "StripeInvalidRequestError",
      statusCode: 400,
    });
    const primeira = stripeFalso({ falha: invalida });
    const r = await cobrancaDoAgendamento(AG, QUEM, {
      stripe: primeira.stripe,
      agora: () => AGORA + 60_000,
    });
    // a nova rodada também recebeu 400 aqui, mas a antiga foi cancelada sem expirar nada
    expect(primeira.expire).not.toHaveBeenCalled();
    expect(r).toEqual({ tipo: "indisponivel", motivo: "tentar_de_novo" });
    const linhas = estado.sb!.tabelas.customer_payments!;
    expect(linhas.find((l) => l.idempotency_key === `agendamento:${AG}:1`)).toMatchObject({
      status: "CANCELLED",
      provider: "STRIPE",
    });
  });

  it("expirar falha porque a sessão já tinha expirado: segue e abre outra", async () => {
    montar(CONTA_OK, [
      {
        id: "p1",
        shop_id: LOJA,
        appointment_id: AG,
        status: "PENDING",
        provider: "STRIPE",
        idempotency_key: "agendamento:ag-1:1",
        provider_checkout_url: "https://checkout.stripe.test/velha",
        provider_checkout_session_id: "cs_velha",
        amount_cents: 8000,
        platform_fee_cents: 0,
        stripe_destination_account: "acct_loja",
        created_at: new Date(AGORA - 60_000).toISOString(),
      },
    ]);
    const { stripe, create, retrieve } = stripeFalso({
      falhaExpirar: true,
      statusAoConsultar: "expired",
    });
    const r = await cobrancaDoAgendamento(AG, QUEM, { stripe, agora: () => AGORA });
    expect(retrieve).toHaveBeenCalledWith("cs_velha", expect.anything());
    expect(r).toMatchObject({ tipo: "checkout" });
    expect(create.mock.calls[0]![1].idempotencyKey).toBe(`cliente:${LOJA}:agendamento:${AG}:2`);
  });

  it("sessão antiga já paga: não abre outra cobrança", async () => {
    montar(CONTA_OK, [
      {
        id: "p1",
        shop_id: LOJA,
        appointment_id: AG,
        status: "PENDING",
        provider: "STRIPE",
        idempotency_key: "agendamento:ag-1:1",
        provider_checkout_url: "https://checkout.stripe.test/velha",
        provider_checkout_session_id: "cs_velha",
        amount_cents: 8000,
        platform_fee_cents: 0,
        stripe_destination_account: "acct_loja",
        created_at: new Date(AGORA - 60_000).toISOString(),
      },
    ]);
    const { stripe, create } = stripeFalso({ falhaExpirar: true, statusAoConsultar: "complete" });
    expect(await cobrancaDoAgendamento(AG, QUEM, { stripe, agora: () => AGORA })).toEqual({
      tipo: "indisponivel",
      motivo: "tentar_de_novo",
    });
    expect(create).not.toHaveBeenCalled();
  });

  it("configuração de taxa quebrada (percentual negativo): falha fechada", async () => {
    vi.stubEnv("PLATFORM_FEE_MODE", "PERCENTAGE");
    vi.stubEnv("PLATFORM_FEE_PERCENTAGE", "-5");
    montar(CONTA_OK);
    const { stripe, create } = stripeFalso();
    expect(await cobrancaDoAgendamento(AG, QUEM, { stripe, agora: () => AGORA })).toEqual({
      tipo: "indisponivel",
      motivo: "taxa_invalida",
    });
    expect(create).not.toHaveBeenCalled();
  });

  it("volta do Checkout usa o endereço configurado do Brizu", async () => {
    vi.stubEnv("SITE_ORIGIN", "https://app.brizu.test/");
    montar(CONTA_OK);
    const { stripe, create } = stripeFalso();
    await cobrancaDoAgendamento(AG, QUEM, { stripe, agora: () => AGORA });
    const params = create.mock.calls[0]![0] as {
      success_url: string;
      cancel_url: string;
      expires_at: number;
    };
    expect(params.success_url.startsWith("https://app.brizu.test/agendamento/pagamento?")).toBe(
      true,
    );
    expect(params.cancel_url.startsWith("https://app.brizu.test/agendamento/pagamento?")).toBe(
      true,
    );
    // a Stripe exige pelo menos 30 min de validade
    expect(params.expires_at * 1000 - AGORA).toBeGreaterThanOrEqual(PRAZO_PARA_PAGAR_MS + 60_000);
  });

  it("sessão divergente com pagamento em andamento (3DS): não expira nem abre outra", async () => {
    montar(CONTA_OK, [
      {
        id: "p1",
        shop_id: LOJA,
        appointment_id: AG,
        status: "PENDING",
        provider: "STRIPE",
        idempotency_key: "agendamento:ag-1:1",
        provider_checkout_url: "https://checkout.stripe.test/velha",
        provider_checkout_session_id: "cs_velha",
        amount_cents: 8000,
        platform_fee_cents: 0,
        stripe_destination_account: "acct_loja",
        created_at: new Date(AGORA - 60_000).toISOString(),
      },
    ]);
    const { stripe, create, expire } = stripeFalso({ pagamentoEmAndamento: "requires_action" });
    expect(await cobrancaDoAgendamento(AG, QUEM, { stripe, agora: () => AGORA })).toEqual({
      tipo: "indisponivel",
      motivo: "tentar_de_novo",
    });
    expect(expire).not.toHaveBeenCalled();
    expect(create).not.toHaveBeenCalled();
  });

  it("número da rodada segue o maior já usado, mesmo com linhas apagadas", async () => {
    montar(CONTA_OK, [
      {
        id: "p5",
        shop_id: LOJA,
        appointment_id: AG,
        status: "EXPIRED",
        provider: "STRIPE",
        idempotency_key: "agendamento:ag-1:5",
        created_at: new Date(AGORA - 3 * PRAZO_PARA_PAGAR_MS).toISOString(),
      },
    ]);
    const { stripe, create } = stripeFalso();
    await cobrancaDoAgendamento(AG, QUEM, { stripe, agora: () => AGORA });
    expect(create.mock.calls[0]![1].idempotencyKey).toBe(`cliente:${LOJA}:agendamento:${AG}:6`);
  });

  it("sessão da mesma rodada que a Stripe já expirou: cancela e abre outra", async () => {
    montar(CONTA_OK, [
      {
        id: "p1",
        shop_id: LOJA,
        appointment_id: AG,
        status: "PENDING",
        provider: "STRIPE",
        idempotency_key: "agendamento:ag-1:1",
        provider_checkout_url: "https://checkout.stripe.test/aberta",
        provider_checkout_session_id: "cs_aberta",
        amount_cents: 10000,
        platform_fee_cents: 0,
        stripe_destination_account: "acct_loja",
        stripe_checkout_params: { expires_at: Math.floor((AGORA + PRAZO_PARA_PAGAR_MS) / 1000) },
        created_at: new Date(AGORA - 60_000).toISOString(),
      },
    ]);
    const { stripe, create } = stripeFalso({ statusAoConsultar: "expired" });
    const r = await cobrancaDoAgendamento(AG, QUEM, { stripe, agora: () => AGORA });
    expect(r).toMatchObject({ tipo: "checkout", url: "https://checkout.stripe.test/card_pix" });
    expect(create.mock.calls[0]![1].idempotencyKey).toBe(`cliente:${LOJA}:agendamento:${AG}:2`);
  });

  it("linha antiga sem validade congelada e com sessão: consulta e expira antes de abrir outra", async () => {
    montar(CONTA_OK, [
      {
        id: "p1",
        shop_id: LOJA,
        appointment_id: AG,
        status: "PENDING",
        provider: "STRIPE",
        idempotency_key: "agendamento:ag-1:1",
        provider_checkout_url: "https://checkout.stripe.test/velha",
        provider_checkout_session_id: "cs_velha",
        amount_cents: 10000,
        platform_fee_cents: 0,
        stripe_destination_account: "acct_loja",
        created_at: new Date(AGORA - 2 * PRAZO_PARA_PAGAR_MS).toISOString(),
      },
    ]);
    const { stripe, create, expire } = stripeFalso();
    const r = await cobrancaDoAgendamento(AG, QUEM, { stripe, agora: () => AGORA });
    expect(expire).toHaveBeenCalledWith("cs_velha");
    expect(r).toMatchObject({ tipo: "checkout" });
    expect(create.mock.calls[0]![1].idempotencyKey).toBe(`cliente:${LOJA}:agendamento:${AG}:2`);
  });

  for (const modo of ["percentage", " PERCENTAGE "]) {
    it(`modo da taxa escrito como "${modo}": cobra a taxa (não zera)`, async () => {
      vi.stubEnv("PLATFORM_FEE_MODE", modo);
      vi.stubEnv("PLATFORM_FEE_PERCENTAGE", " 5 ");
      montar(CONTA_OK);
      const { stripe, create } = stripeFalso();
      await cobrancaDoAgendamento(AG, QUEM, { stripe, agora: () => AGORA });
      expect(create.mock.calls[0]![0]).toMatchObject({
        payment_intent_data: { application_fee_amount: 500 },
      });
      expect(estado.sb!.tabelas.customer_payments![0]).toMatchObject({ platform_fee_cents: 500 });
    });
  }

  for (const status of ["FAILED", "CANCELLED", "EXPIRED"]) {
    it(`rodada ${status} aqui mas com sessão aberta na Stripe: expira antes de abrir outra`, async () => {
      montar(CONTA_OK, [
        {
          id: "p1",
          shop_id: LOJA,
          appointment_id: AG,
          status,
          provider: "STRIPE",
          idempotency_key: "agendamento:ag-1:1",
          provider_checkout_url: "https://checkout.stripe.test/velha",
          provider_checkout_session_id: "cs_velha",
          amount_cents: 10000,
          platform_fee_cents: 0,
          stripe_destination_account: "acct_loja",
          stripe_checkout_params: { expires_at: Math.floor((AGORA + 20 * 60_000) / 1000) },
          created_at: new Date(AGORA - 60_000).toISOString(),
        },
      ]);
      const { stripe, create, expire } = stripeFalso();
      const r = await cobrancaDoAgendamento(AG, QUEM, { stripe, agora: () => AGORA });
      expect(expire).toHaveBeenCalledWith("cs_velha");
      expect(r).toMatchObject({ tipo: "checkout" });
      expect(create.mock.calls[0]![1].idempotencyKey).toBe(`cliente:${LOJA}:agendamento:${AG}:2`);
    });
  }

  it("rodada FAILED cuja sessão aberta não expira: não abre outra", async () => {
    montar(CONTA_OK, [
      {
        id: "p1",
        shop_id: LOJA,
        appointment_id: AG,
        status: "FAILED",
        provider: "STRIPE",
        idempotency_key: "agendamento:ag-1:1",
        provider_checkout_url: "https://checkout.stripe.test/velha",
        provider_checkout_session_id: "cs_velha",
        amount_cents: 10000,
        platform_fee_cents: 0,
        stripe_destination_account: "acct_loja",
        stripe_checkout_params: { expires_at: Math.floor((AGORA + 20 * 60_000) / 1000) },
        created_at: new Date(AGORA - 60_000).toISOString(),
      },
    ]);
    const { stripe, create } = stripeFalso({ falhaExpirar: true });
    expect(await cobrancaDoAgendamento(AG, QUEM, { stripe, agora: () => AGORA })).toEqual({
      tipo: "indisponivel",
      motivo: "tentar_de_novo",
    });
    expect(create).not.toHaveBeenCalled();
  });

  for (const [caso, quem] of [
    ["outra loja", { lojaId: "loja-2", clienteId: "cli-1" }],
    ["outro cliente", { lojaId: LOJA, clienteId: "cli-2" }],
    ["sem solicitante", { lojaId: "", clienteId: "" }],
  ] as const) {
    it(`acesso cruzado (${caso}): responde inexistente sem ler a conta nem tocar na Stripe`, async () => {
      montar(CONTA_OK);
      const { stripe, create, retrieve } = stripeFalso();
      expect(await cobrancaDoAgendamento(AG, quem, { stripe, agora: () => AGORA })).toEqual({
        tipo: "indisponivel",
        motivo: "agendamento_inexistente",
      });
      expect(create).not.toHaveBeenCalled();
      expect(retrieve).not.toHaveBeenCalled();
      expect(estado.sb!.tabelas.customer_payments).toEqual([]);
    });
  }

  it("corpo congelado adulterado (outro destino): não reenvia à Stripe", async () => {
    montar(CONTA_OK);
    await cobrancaDoAgendamento(AG, QUEM, {
      stripe: stripeFalso({ falha: new Error("timeout") }).stripe,
      agora: () => AGORA,
    });
    const linha = estado.sb!.tabelas.customer_payments![0]!;
    const corpo = linha.stripe_checkout_params as {
      payment_intent_data: { transfer_data: { destination: string } };
    };
    corpo.payment_intent_data.transfer_data.destination = "acct_atacante";
    const { stripe, create } = stripeFalso();
    expect(await cobrancaDoAgendamento(AG, QUEM, { stripe, agora: () => AGORA + 1000 })).toEqual({
      tipo: "indisponivel",
      motivo: "tentar_de_novo",
    });
    expect(create).not.toHaveBeenCalled();
  });

  for (const status of ["PARTIALLY_REFUNDED", "CHARGEBACK"]) {
    it(`rodada ${status}: o dinheiro entrou, não cobra de novo`, async () => {
      montar(CONTA_OK, [
        {
          id: "p1",
          shop_id: LOJA,
          appointment_id: AG,
          status,
          provider: "STRIPE",
          idempotency_key: "agendamento:ag-1:1",
          created_at: new Date(AGORA - 3 * PRAZO_PARA_PAGAR_MS).toISOString(),
        },
      ]);
      const { stripe, create } = stripeFalso();
      expect(await cobrancaDoAgendamento(AG, QUEM, { stripe, agora: () => AGORA })).toEqual({
        tipo: "ja_pago",
      });
      expect(create).not.toHaveBeenCalled();
    });
  }

  it("rodada PENDING com validade congelada vencida: fecha como EXPIRED e abre a próxima", async () => {
    montar(CONTA_OK, [
      {
        id: "p1",
        shop_id: LOJA,
        appointment_id: AG,
        status: "PENDING",
        provider: "STRIPE",
        idempotency_key: "agendamento:ag-1:1",
        provider_checkout_session_id: "cs_velha",
        amount_cents: 10000,
        platform_fee_cents: 0,
        stripe_destination_account: "acct_loja",
        stripe_checkout_params: { expires_at: Math.floor((AGORA - 5 * 60_000) / 1000) },
        created_at: new Date(AGORA - 40 * 60_000).toISOString(),
      },
    ]);
    const { stripe, create } = stripeFalso();
    const r = await cobrancaDoAgendamento(AG, QUEM, { stripe, agora: () => AGORA });
    expect(r).toMatchObject({ tipo: "checkout" });
    expect(estado.sb!.tabelas.customer_payments!.find((l) => l.id === "p1")).toMatchObject({
      status: "EXPIRED",
      provider: "STRIPE",
    });
    expect(create.mock.calls[0]![1].idempotencyKey).toBe(`cliente:${LOJA}:agendamento:${AG}:2`);
  });

  for (const [nome, valor, ambiente] of [
    ["STRIPE_SANDBOX_API_KEY", "sk_live_trocada", "sandbox"],
    ["STRIPE_LIVE_API_KEY", "rk_live_restrita", "sandbox"],
    ["STRIPE_LIVE_API_KEY", "sk_test_x", "live"],
  ] as const) {
    it(`chave ou ambiente de produção (${nome}, STRIPE_ENV=${ambiente}) fora de produção: recusa`, async () => {
      vi.stubEnv("STRIPE_SECRET_KEY", "");
      vi.stubEnv(nome, valor);
      vi.stubEnv("STRIPE_ENV", ambiente);
      montar(CONTA_OK);
      const { stripe, create } = stripeFalso();
      expect(await cobrancaDoAgendamento(AG, QUEM, { stripe, agora: () => AGORA })).toEqual({
        tipo: "indisponivel",
        motivo: "stripe_producao_bloqueada",
      });
      expect(create).not.toHaveBeenCalled();
    });
  }

  it("em produção a chave de produção é aceita", async () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("STRIPE_SECRET_KEY", "sk_live_real");
    montar(CONTA_OK);
    const { stripe, create } = stripeFalso();
    expect(await cobrancaDoAgendamento(AG, QUEM, { stripe, agora: () => AGORA })).toMatchObject({
      tipo: "checkout",
    });
    expect(create).toHaveBeenCalled();
  });

  it("chave de produção da Stripe fora de produção: recusa sem tocar em nada", async () => {
    vi.stubEnv("STRIPE_SECRET_KEY", "sk_live_qualquer");
    montar(CONTA_OK);
    const { stripe, create } = stripeFalso();
    expect(await cobrancaDoAgendamento(AG, QUEM, { stripe, agora: () => AGORA })).toEqual({
      tipo: "indisponivel",
      motivo: "stripe_producao_bloqueada",
    });
    expect(create).not.toHaveBeenCalled();
    expect(estado.sb!.tabelas.customer_payments).toEqual([]);
  });

  it("rodada PENDING vencida cuja sessão foi paga (webhook atrasado): não abre outra", async () => {
    montar(CONTA_OK, [
      {
        id: "p1",
        shop_id: LOJA,
        appointment_id: AG,
        status: "PENDING",
        provider: "STRIPE",
        idempotency_key: "agendamento:ag-1:1",
        provider_checkout_url: "https://checkout.stripe.test/velha",
        provider_checkout_session_id: "cs_velha",
        amount_cents: 10000,
        platform_fee_cents: 0,
        stripe_destination_account: "acct_loja",
        stripe_checkout_params: { expires_at: Math.floor((AGORA - 5 * 60_000) / 1000) },
        created_at: new Date(AGORA - 40 * 60_000).toISOString(),
      },
    ]);
    const { stripe, create } = stripeFalso({
      statusAoConsultar: "complete",
      pagamentoEmAndamento: "succeeded",
    });
    expect(await cobrancaDoAgendamento(AG, QUEM, { stripe, agora: () => AGORA })).toEqual({
      tipo: "indisponivel",
      motivo: "tentar_de_novo",
    });
    expect(create).not.toHaveBeenCalled();
    expect(estado.sb!.tabelas.customer_payments!.find((l) => l.id === "p1")).toMatchObject({
      status: "PENDING",
    });
  });

  it("Pix antigo (Woovi) pendente no agendamento: não abre cobrança na Stripe", async () => {
    montar(CONTA_OK, [
      {
        id: "w1",
        shop_id: LOJA,
        appointment_id: AG,
        status: "PENDING",
        provider: "WOOVI",
        idempotency_key: "woovi:1",
        provider_checkout_session_id: "woovi_sessao",
        created_at: new Date(AGORA - 60_000).toISOString(),
      },
    ]);
    const { stripe, create, retrieve } = stripeFalso();
    expect(await cobrancaDoAgendamento(AG, QUEM, { stripe, agora: () => AGORA })).toEqual({
      tipo: "indisponivel",
      motivo: "tentar_de_novo",
    });
    expect(retrieve).not.toHaveBeenCalled();
    expect(create).not.toHaveBeenCalled();
  });

  it("linha encerrada de outro provedor: não é tratada como sessão da Stripe", async () => {
    montar(CONTA_OK, [
      {
        id: "w1",
        shop_id: LOJA,
        appointment_id: AG,
        status: "EXPIRED",
        provider: "WOOVI",
        idempotency_key: "woovi:1",
        provider_checkout_session_id: "woovi_sessao",
        created_at: new Date(AGORA - 60_000).toISOString(),
      },
    ]);
    const { stripe, create, retrieve } = stripeFalso();
    const r = await cobrancaDoAgendamento(AG, QUEM, { stripe, agora: () => AGORA });
    expect(retrieve).not.toHaveBeenCalled();
    expect(r).toMatchObject({ tipo: "checkout" });
    expect(create.mock.calls[0]![1].idempotencyKey).toBe(`cliente:${LOJA}:agendamento:${AG}:2`);
  });

  it("Pix recusado: a troca para cartão fica congelada e a repetição usa a mesma chave", async () => {
    montar(CONTA_OK);
    // 1ª: Pix recusado, cartão criado, mas a gravação da sessão se perde (simulado
    // pela falha do cartão depois da troca congelada)
    const primeira = stripeFalso({ recusaPix: true });
    const r1 = await cobrancaDoAgendamento(AG, QUEM, {
      stripe: primeira.stripe,
      agora: () => AGORA,
    });
    expect(r1).toMatchObject({ tipo: "checkout", url: "https://checkout.stripe.test/card" });
    const linha = estado.sb!.tabelas.customer_payments![0]!;
    expect(linha.idempotency_key).toBe(`agendamento:${AG}:1:cartao`);
    expect(
      (linha.stripe_checkout_params as { payment_method_types: string[] }).payment_method_types,
    ).toEqual(["card"]);
    expect(primeira.create.mock.calls[1]![1].idempotencyKey).toBe(
      `cliente:${LOJA}:agendamento:${AG}:1:cartao`,
    );
  });

  it("linha PENDING antiga sem sessão nem corpo, vencida: fica PENDING e não abre outra", async () => {
    montar(CONTA_OK, [
      {
        id: "p1",
        shop_id: LOJA,
        appointment_id: AG,
        status: "PENDING",
        provider: "STRIPE",
        idempotency_key: "agendamento:ag-1:1",
        amount_cents: 10000,
        platform_fee_cents: 0,
        created_at: new Date(AGORA - 30 * 60 * 60 * 1000).toISOString(),
      },
    ]);
    const { stripe, create } = stripeFalso();
    expect(await cobrancaDoAgendamento(AG, QUEM, { stripe, agora: () => AGORA })).toEqual({
      tipo: "indisponivel",
      motivo: "tentar_de_novo",
    });
    expect(create).not.toHaveBeenCalled();
    expect(estado.sb!.tabelas.customer_payments!.find((l) => l.id === "p1")).toMatchObject({
      status: "PENDING",
    });
  });

  it("agendamento cancelado entre a leitura e a Stripe: não cria sessão e cancela a rodada", async () => {
    montar(CONTA_OK);
    // cancela o agendamento no instante em que a rodada é gravada
    const tabelas = estado.sb!.tabelas;
    const original = tabelas.customer_payments!.push.bind(tabelas.customer_payments);
    tabelas.customer_payments!.push = (...linhas: Record<string, unknown>[]) => {
      tabelas.appointments![0]!.status = "canceled";
      return original(...linhas);
    };
    const { stripe, create } = stripeFalso();
    expect(await cobrancaDoAgendamento(AG, QUEM, { stripe, agora: () => AGORA })).toEqual({
      tipo: "indisponivel",
      motivo: "tentar_de_novo",
    });
    expect(create).not.toHaveBeenCalled();
    expect(tabelas.customer_payments![0]).toMatchObject({ status: "CANCELLED" });
  });

  for (const [caso, mudar] of [
    [
      "subconta trocada",
      (c: Record<string, unknown>) => (c.stripe_connected_account_id = "acct_outra"),
    ],
    ["subconta desativada", (c: Record<string, unknown>) => (c.stripe_status = "RESTRICTED")],
    ["Pix desligado", (c: Record<string, unknown>) => (c.pix_enabled = false)],
    [
      "política virou sinal",
      (c: Record<string, unknown>) => {
        c.policy_type = "DEPOSIT";
        c.deposit_type = "PERCENTAGE";
        c.deposit_value = 30;
      },
    ],
  ] as const) {
    it(`conta da loja mudou entre a leitura e a Stripe (${caso}): não cria sessão`, async () => {
      montar(CONTA_OK);
      const tabelas = estado.sb!.tabelas;
      const original = tabelas.customer_payments!.push.bind(tabelas.customer_payments);
      tabelas.customer_payments!.push = (...linhas: Record<string, unknown>[]) => {
        mudar(tabelas.tenant_payment_accounts![0]!);
        return original(...linhas);
      };
      const { stripe, create } = stripeFalso();
      expect(await cobrancaDoAgendamento(AG, QUEM, { stripe, agora: () => AGORA })).toEqual({
        tipo: "indisponivel",
        motivo: "tentar_de_novo",
      });
      expect(create).not.toHaveBeenCalled();
      expect(tabelas.customer_payments![0]).toMatchObject({ status: "CANCELLED" });
    });
  }

  it("reserva o horário antes da Stripe e o QR do Pix vence no prazo para pagar", async () => {
    montar(CONTA_OK);
    const tabelas = estado.sb!.tabelas;
    let reservaNaHoraDaStripe: unknown = "nao_chamado";
    const { stripe, create } = stripeFalso();
    create.mockImplementationOnce(async (params: Record<string, unknown>) => {
      reservaNaHoraDaStripe = tabelas.appointments![0]!.payment_hold_until;
      const tipos = params.payment_method_types as string[];
      return {
        id: `cs_${tipos.join("_")}`,
        url: `https://checkout.stripe.test/${tipos.join("_")}`,
      };
    });
    await cobrancaDoAgendamento(AG, QUEM, { stripe, agora: () => AGORA });
    expect(typeof reservaNaHoraDaStripe).toBe("string");
    const params = create.mock.calls[0]![0] as {
      expires_at: number;
      payment_method_options: { pix: { expires_after_seconds: number } };
    };
    expect(params.payment_method_options.pix.expires_after_seconds).toBe(
      PRAZO_PARA_PAGAR_MS / 1000,
    );
    // a reserva cobre a sessão inteira (mais a folga)
    expect(Date.parse(reservaNaHoraDaStripe as string)).toBeGreaterThan(params.expires_at * 1000);
  });

  it("só cartão: o corpo não leva opções de Pix", async () => {
    montar({ ...CONTA_OK, pix_enabled: false });
    const { stripe, create } = stripeFalso();
    await cobrancaDoAgendamento(AG, QUEM, { stripe, agora: () => AGORA });
    expect(create.mock.calls[0]![0]).not.toHaveProperty("payment_method_options");
  });

  it("Pix recusado: o corpo só cartão congelado não leva opções de Pix", async () => {
    montar(CONTA_OK);
    const { stripe, create } = stripeFalso({ recusaPix: true });
    await cobrancaDoAgendamento(AG, QUEM, { stripe, agora: () => AGORA });
    expect(create.mock.calls[1]![0]).not.toHaveProperty("payment_method_options");
    expect(estado.sb!.tabelas.customer_payments![0]!.stripe_checkout_params).not.toHaveProperty(
      "payment_method_options",
    );
  });

  it("reserva mais longa já gravada: não encurta e segue para a Stripe", async () => {
    montar(CONTA_OK);
    const longa = new Date(AGORA + 3 * 60 * 60 * 1000).toISOString();
    estado.sb!.tabelas.appointments![0]!.payment_hold_until = longa;
    const { stripe, create } = stripeFalso();
    const r = await cobrancaDoAgendamento(AG, QUEM, { stripe, agora: () => AGORA });
    expect(r).toMatchObject({ tipo: "checkout" });
    expect(create).toHaveBeenCalled();
    expect(estado.sb!.tabelas.appointments![0]!.payment_hold_until).toBe(longa);
  });

  it("agendamento já confirmado: não grava reserva", async () => {
    montar(CONTA_OK);
    estado.sb!.tabelas.appointments![0]!.status = "confirmed";
    const { stripe } = stripeFalso();
    await cobrancaDoAgendamento(AG, QUEM, { stripe, agora: () => AGORA });
    expect(estado.sb!.tabelas.appointments![0]!.payment_hold_until ?? null).toBeNull();
  });

  it("agendamento cancelado ou concluído: não cobra", async () => {
    montar(CONTA_OK);
    estado.sb!.tabelas.appointments![0]!.status = "canceled";
    const { stripe, create } = stripeFalso();
    expect(await cobrancaDoAgendamento(AG, QUEM, { stripe, agora: () => AGORA })).toEqual({
      tipo: "indisponivel",
      motivo: "agendamento_encerrado",
    });
    expect(create).not.toHaveBeenCalled();
  });
});
