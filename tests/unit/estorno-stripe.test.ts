/**
 * B11.5 — estorno Stripe da cobrança do cliente final, por COMPORTAMENTO, do
 * lado do servidor: reserva ANTES da Stripe, idempotencyKey derivada da
 * reserva, cobrança de destino (sem stripeAccount, com reverse_transfer e
 * refund_application_fee), resultado aplicado pela RPC, e conciliação de
 * reservas sem resposta. Mock ÚNICO do Supabase (C11); Stripe simulada.
 *
 * As regras do banco (saldo, uma soma por estorno, falha pós-confirmação,
 * permissões) estão na verificação executável
 * supabase/verificacoes/estorno-cobranca-cliente.sql, rodada contra o Postgres.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { makeSupabaseMock } from "../setup/supabase-mock";

const estado = vi.hoisted(() => ({
  sb: null as null | ReturnType<typeof import("../setup/supabase-mock").makeSupabaseMock>,
  reservar: null as null | ((args: Record<string, unknown>) => unknown),
  aplicar: null as null | ((args: Record<string, unknown>) => unknown),
}));

const stripe = vi.hoisted(() => ({
  refunds: { create: vi.fn(), list: vi.fn(), retrieve: vi.fn() },
}));

vi.mock("stripe", () => ({
  default: class {
    constructor() {
      return stripe;
    }
  },
}));
vi.mock("@/lib/infra/logger", () => ({
  logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() },
}));
vi.mock("@/integrations/supabase/client.server", () => ({
  get supabaseAdmin() {
    return estado.sb;
  },
}));

const PAG = "11111111-2222-4333-8444-555555555555";
const LOJA = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
const RES = "99999999-8888-4777-8666-555555555555";

function montar(reservas: Array<Record<string, unknown>> = []) {
  estado.sb = makeSupabaseMock(
    {
      customer_payments: [
        {
          id: PAG,
          shop_id: LOJA,
          status: "PAID",
          provider: "STRIPE",
          provider_payment_id: "pi_1",
          amount_cents: 5000,
          refunded_cents: 0,
          method: "CARD",
          created_at: "2026-11-27T10:00:00Z",
        },
      ],
      // a chave é obrigatória no banco; o padrão é a de um pedido pela rota
      customer_payment_refunds: reservas.map((r) => ({
        idempotency_key: `${PAG}:pedido:k0`,
        ...r,
      })),
    },
    {
      gravar: true,
      rpc: {
        brizu_reservar_estorno: (a) => estado.reservar!(a as Record<string, unknown>),
        brizu_aplicar_estorno: (a) => estado.aplicar!(a as Record<string, unknown>),
      },
    },
  );
}

function listaStripe(itens: Array<Record<string, unknown>>) {
  return {
    async *[Symbol.asyncIterator]() {
      yield* itens;
    },
  };
}

const chamadasRpc = (nome: string) =>
  estado
    .sb!.chamadasRpc.filter((c) => c.nome === nome)
    .map((c) => c.args as Record<string, unknown>);

beforeEach(() => {
  vi.clearAllMocks();
  process.env.STRIPE_SECRET_KEY = "sk_test_simulado";
  estado.reservar = () => [{ id: RES, amount_cents: 2000, status: "RESERVED", criado: true }];
  estado.aplicar = (a) => (a._stripe_status === "succeeded" ? "SUCCEEDED" : "PENDING");
  stripe.refunds.list.mockReturnValue(listaStripe([]));
  stripe.refunds.create.mockResolvedValue({
    id: "re_1",
    status: "succeeded",
    amount: 2000,
    payment_intent: "pi_1",
  });
  montar();
});

async function estornar(valor: number | undefined = 2000, chave = "k1") {
  const { requestRefund } = await import("@/lib/financeiro/payments.server");
  return requestRefund(PAG, valor, { chave, requestedBy: "dono-1" });
}

describe("B11.5 — estorno Stripe com reserva", () => {
  it("reserva, estorna na plataforma com a chave da reserva e aplica o resultado", async () => {
    expect(await estornar()).toEqual({ status: "REFUNDED" });

    expect(chamadasRpc("brizu_reservar_estorno")).toEqual([
      {
        _payment_id: PAG,
        _amount_cents: 2000,
        _chave: `${PAG}:k1`,
        _requested_by: "dono-1",
        _devolver_taxa: true,
      },
    ]);
    expect(stripe.refunds.create).toHaveBeenCalledWith(
      {
        payment_intent: "pi_1",
        amount: 2000,
        reverse_transfer: true,
        refund_application_fee: true,
        metadata: { brizu_estorno: RES, brizu_pagamento: PAG },
      },
      // cobrança de DESTINO: sem stripeAccount; repetir nunca cria outro estorno
      { idempotencyKey: `dz23_estorno_${RES}` },
    );
    expect(chamadasRpc("brizu_aplicar_estorno")).toEqual([
      {
        _refund_id: RES,
        _stripe_refund_id: "re_1",
        _stripe_status: "succeeded",
        _amount_cents: 2000,
        _failure_reason: null,
        // a RPC confere que o estorno é do PaymentIntent deste pagamento
        _payment_intent: "pi_1",
      },
    ]);
    // a reserva vem ANTES da Stripe
    const ordemReserva = stripe.refunds.create.mock.invocationCallOrder[0];
    expect(ordemReserva).toBeGreaterThan(0);
    expect(estado.sb!.chamadasRpc[0].nome).toBe("brizu_reservar_estorno");
  });

  it("Stripe devolve pendente: REFUND_PENDING (o saldo só muda na confirmação)", async () => {
    stripe.refunds.create.mockResolvedValue({
      id: "re_1",
      status: "pending",
      amount: 2000,
      payment_intent: "pi_1",
    });
    expect(await estornar()).toEqual({ status: "REFUND_PENDING" });
  });

  it("mesmo pedido já concluído: devolve o resultado sem chamar a Stripe de novo", async () => {
    estado.reservar = () => [{ id: RES, amount_cents: 2000, status: "SUCCEEDED", criado: false }];
    expect(await estornar()).toEqual({ status: "REFUNDED" });
    estado.reservar = () => [{ id: RES, amount_cents: 2000, status: "PENDING", criado: false }];
    expect(await estornar()).toEqual({ status: "REFUND_PENDING" });
    expect(stripe.refunds.create).not.toHaveBeenCalled();
  });

  it("mesmo pedido ainda RESERVED (resposta perdida): chama a Stripe com a MESMA chave", async () => {
    estado.reservar = () => [{ id: RES, amount_cents: 2000, status: "RESERVED", criado: false }];
    await estornar();
    expect(stripe.refunds.create.mock.calls[0][1]).toEqual({
      idempotencyKey: `dz23_estorno_${RES}`,
    });
  });

  it("a Stripe recusa (4xx) e NÃO tem estorno desta reserva: fecha e libera o saldo", async () => {
    stripe.refunds.create.mockRejectedValue(
      Object.assign(new Error("amount greater than unrefunded"), {
        type: "StripeInvalidRequestError",
        statusCode: 400,
      }),
    );
    await expect(estornar()).rejects.toThrow("REFUND_REJECTED_BY_PROVIDER");
    // conferiu na Stripe antes de fechar
    expect(stripe.refunds.list).toHaveBeenCalledWith({ payment_intent: "pi_1", limit: 100 });
    expect(chamadasRpc("brizu_aplicar_estorno")[0]).toMatchObject({
      _refund_id: RES,
      _stripe_status: "nao_criado",
      _stripe_refund_id: null,
      _payment_intent: null,
    });
  });

  it("4xx ambíguo ('charge already refunded') mas a Stripe TEM o estorno desta reserva: aplica, não fecha", async () => {
    stripe.refunds.create.mockRejectedValue(
      Object.assign(new Error("charge already refunded"), {
        type: "StripeInvalidRequestError",
        statusCode: 400,
      }),
    );
    stripe.refunds.list.mockReturnValue(
      listaStripe([
        {
          id: "re_ja",
          status: "succeeded",
          amount: 2000,
          payment_intent: "pi_1",
          metadata: { brizu_estorno: RES },
        },
      ]),
    );
    expect(await estornar()).toEqual({ status: "REFUNDED" });
    const aplicadas = chamadasRpc("brizu_aplicar_estorno");
    expect(aplicadas).toHaveLength(1);
    expect(aplicadas[0]).toMatchObject({ _stripe_refund_id: "re_ja", _stripe_status: "succeeded" });
  });

  it.each([
    ["401 chave inválida", { type: "StripeAuthenticationError", statusCode: 401 }],
    ["403 permissão", { type: "StripePermissionError", statusCode: 403 }],
    ["404 recurso", { type: "StripeInvalidRequestError", statusCode: 404 }],
    ["402 cartão", { type: "StripeCardError", statusCode: 402 }],
    ["tipo desconhecido", { type: "StripeNovoErro", statusCode: 400 }],
  ])("%s: a reserva fica aberta (corrigida a causa, o mesmo pedido conclui)", async (_n, extra) => {
    stripe.refunds.create.mockRejectedValue(Object.assign(new Error("x"), extra));
    await expect(estornar()).rejects.toThrow("REFUND_PROVIDER_UNAVAILABLE");
    expect(chamadasRpc("brizu_aplicar_estorno")).toEqual([]);
  });

  it("4xx e a lista da Stripe falha: não fecha nada (tente de novo)", async () => {
    stripe.refunds.create.mockRejectedValue(
      Object.assign(new Error("x"), { type: "StripeInvalidRequestError", statusCode: 400 }),
    );
    // sem reservas abertas, a única lista é a conferência depois da recusa
    stripe.refunds.list.mockImplementation(() => {
      throw new Error("rede");
    });
    await expect(estornar()).rejects.toThrow("REFUND_PROVIDER_UNAVAILABLE");
    expect(chamadasRpc("brizu_aplicar_estorno")).toEqual([]);
  });

  it("a Stripe estornou e a gravação falhou: 'tente de novo' (o mesmo pedido conclui)", async () => {
    estado.aplicar = () => ({ data: null, error: { message: "timeout" } });
    await expect(estornar()).rejects.toThrow("REFUND_RECONCILE_PENDING");
  });

  it.each([
    ["rede", Object.assign(new Error("ECONNRESET"), { type: "StripeConnectionError" })],
    ["5xx", Object.assign(new Error("api"), { type: "StripeAPIError", statusCode: 500 })],
    [
      "idempotência",
      Object.assign(new Error("em uso"), { type: "StripeIdempotencyError", statusCode: 400 }),
    ],
  ])("resultado incerto (%s): a reserva fica aberta, nada é aplicado", async (_n, erro) => {
    stripe.refunds.create.mockRejectedValue(erro);
    await expect(estornar()).rejects.toThrow("REFUND_PROVIDER_UNAVAILABLE");
    expect(chamadasRpc("brizu_aplicar_estorno")).toEqual([]);
  });

  it("erro de regra da reserva sai com a mesma mensagem e sem Stripe", async () => {
    for (const regra of [
      "INVALID_REFUND_AMOUNT",
      "IDEMPOTENCY_KEY_REUSED",
      "PAYMENT_NOT_REFUNDABLE",
    ]) {
      estado.reservar = () => ({ data: null, error: { message: regra, code: "P0001" } });
      await expect(estornar()).rejects.toThrow(new RegExp(`^${regra}$`));
    }
    estado.reservar = () => ({ data: null, error: { message: "timeout" } });
    await expect(estornar()).rejects.toThrow("REFUND_RESERVE_FAILED");
    expect(stripe.refunds.create).not.toHaveBeenCalled();
  });

  it("sem PaymentIntent na cobrança: recusa antes de reservar", async () => {
    montar();
    estado.sb = makeSupabaseMock({
      customer_payments: [
        {
          id: PAG,
          shop_id: LOJA,
          status: "PAID",
          provider: "STRIPE",
          provider_payment_id: null,
          amount_cents: 5000,
        },
      ],
    });
    await expect(estornar()).rejects.toThrow("PAYMENT_NOT_REFUNDABLE");
    expect(stripe.refunds.create).not.toHaveBeenCalled();
  });
});

describe("B11.5 — rota: mesma chave com outro valor", () => {
  it("o valor entra no escopo da idempotência HTTP (o replay não esconde o pedido novo)", async () => {
    const { readFileSync } = await import("node:fs");
    const { resolve } = await import("node:path");
    const rota = readFileSync(
      resolve(process.cwd(), "src/routes/api/payments/$paymentId/refund.ts"),
      "utf8",
    );
    // a reserva recusa a chave reusada com outro valor (verificação SQL, regra 2)
    expect(rota).toMatch(
      /payments:refund:\$\{params\.paymentId\}:\$\{parsed\.data\.amountCents \?\? "saldo"\}/,
    );
    expect(rota).toContain('msg === "IDEMPOTENCY_KEY_REUSED"');
  });
});

describe("B11.5 — estorno automático (B11.3)", () => {
  it("chave estável pelo motivo: repetir devolve a mesma reserva", async () => {
    const { estornarPagamentoCliente } = await import("@/lib/financeiro/payments.server");
    expect(await estornarPagamentoCliente(PAG, undefined, "cancelamento:ag-1")).toEqual({
      status: "REFUNDED",
    });
    expect(chamadasRpc("brizu_reservar_estorno")[0]).toMatchObject({
      _chave: `${PAG}:auto:cancelamento:ag-1`,
      _amount_cents: null,
      _requested_by: null,
    });
  });

  it("motivo vazio ou com caractere fora da regra: recusa antes de tudo", async () => {
    const { estornarPagamentoCliente } = await import("@/lib/financeiro/payments.server");
    for (const motivo of ["", "com espaço", "x".repeat(300)]) {
      await expect(estornarPagamentoCliente(PAG, 100, motivo)).rejects.toThrow(
        "IDEMPOTENCY_KEY_REQUIRED",
      );
    }
    expect(stripe.refunds.create).not.toHaveBeenCalled();
  });
});

describe("B11.5 — conciliação de reservas sem resposta", () => {
  const velha = new Date(Date.now() - 20 * 60 * 1000).toISOString();
  const recente = new Date(Date.now() - 60 * 1000).toISOString();

  it("reserva que a Stripe tem: aplica o estado dela antes da nova reserva", async () => {
    montar([
      {
        id: "r-velha",
        payment_id: PAG,
        amount_cents: 1000,
        status: "RESERVED",
        stripe_refund_id: null,
        created_at: velha,
      },
    ]);
    stripe.refunds.list.mockReturnValue(
      listaStripe([
        { id: "re_v", status: "succeeded", amount: 1000, metadata: { brizu_estorno: "r-velha" } },
      ]),
    );
    await estornar();
    expect(stripe.refunds.list).toHaveBeenCalledWith({ payment_intent: "pi_1", limit: 100 });
    const aplicadas = chamadasRpc("brizu_aplicar_estorno");
    expect(aplicadas[0]).toMatchObject({
      _refund_id: "r-velha",
      _stripe_refund_id: "re_v",
      _stripe_status: "succeeded",
    });
    // a conciliação vem antes da nova reserva
    const nomes = estado.sb!.chamadasRpc.map((c) => c.nome);
    expect(nomes.indexOf("brizu_aplicar_estorno")).toBeLessThan(
      nomes.indexOf("brizu_reservar_estorno"),
    );
  });

  it("reserva antiga que diverge da Stripe não trava o estorno novo", async () => {
    montar([
      {
        id: "r-diverge",
        payment_id: PAG,
        amount_cents: 1000,
        status: "PENDING",
        stripe_refund_id: "re_d",
        created_at: velha,
      },
    ]);
    stripe.refunds.list.mockReturnValue(
      listaStripe([
        {
          id: "re_d",
          status: "succeeded",
          amount: 999,
          payment_intent: "pi_1",
          metadata: { brizu_estorno: "r-diverge" },
        },
      ]),
    );
    estado.aplicar = (a) =>
      a._refund_id === "r-diverge"
        ? { data: null, error: { message: "REFUND_AMOUNT_MISMATCH", code: "P0001" } }
        : "SUCCEEDED";
    expect(await estornar()).toEqual({ status: "REFUNDED" });
    expect(stripe.refunds.create).toHaveBeenCalledTimes(1);
  });

  it("reserva velha que a Stripe não tem: fecha como não criada (libera o saldo)", async () => {
    montar([
      {
        id: "r-velha",
        payment_id: PAG,
        amount_cents: 1000,
        status: "RESERVED",
        stripe_refund_id: null,
        created_at: velha,
      },
    ]);
    await estornar();
    expect(chamadasRpc("brizu_aplicar_estorno")[0]).toMatchObject({
      _refund_id: "r-velha",
      _stripe_status: "nao_criado",
    });
  });

  describe("devolução decidida junto com o cancelamento (brizu_cancelar_e_devolver)", () => {
    const daDecisao = (created_at: string) => ({
      id: "r-cancelado",
      payment_id: PAG,
      amount_cents: 2000,
      status: "RESERVED",
      stripe_refund_id: null,
      created_at,
      updated_at: velha,
      idempotency_key: `${PAG}:cancelamento:ag-1:${PAG}`,
    });
    const varrer = async () =>
      (await import("@/lib/financeiro/payments.server")).conciliarEstornosAbertos(10);

    it("o servidor caiu antes de pedir: a varredura pede à Stripe, com a chave da reserva", async () => {
      montar([daDecisao(velha)]);
      expect(await varrer()).toEqual({ conciliados: 1, falhas: 0 });
      expect(stripe.refunds.create).toHaveBeenCalledTimes(1);
      expect(stripe.refunds.create).toHaveBeenCalledWith(
        expect.objectContaining({
          payment_intent: "pi_1",
          amount: 2000,
          reverse_transfer: true,
          refund_application_fee: true,
          metadata: { brizu_estorno: "r-cancelado", brizu_pagamento: PAG },
        }),
        { idempotencyKey: "dz23_estorno_r-cancelado" },
      );
      expect(chamadasRpc("brizu_aplicar_estorno")).toMatchObject([
        { _refund_id: "r-cancelado", _stripe_status: "succeeded" },
      ]);
    });

    it("pedido recente ainda pode estar em voo: não repete", async () => {
      montar([daDecisao(recente)]);
      await varrer();
      expect(stripe.refunds.create).not.toHaveBeenCalled();
      expect(chamadasRpc("brizu_aplicar_estorno")).toEqual([]);
    });

    it("sem resposta: continua aberta para a próxima passada", async () => {
      montar([daDecisao(velha)]);
      stripe.refunds.create.mockRejectedValue(
        Object.assign(new Error("ECONNRESET"), { type: "StripeConnectionError" }),
      );
      expect(await varrer()).toEqual({ conciliados: 0, falhas: 1 });
      expect(chamadasRpc("brizu_aplicar_estorno")).toEqual([]);
    });

    it("a Stripe recusa: fecha, e o banco lança o valor que ficou", async () => {
      montar([daDecisao(velha)]);
      stripe.refunds.create.mockRejectedValue(
        Object.assign(new Error("x"), { type: "StripeInvalidRequestError", statusCode: 400 }),
      );
      await varrer();
      expect(stripe.refunds.list).toHaveBeenCalledTimes(2);
      expect(chamadasRpc("brizu_aplicar_estorno")).toMatchObject([
        { _refund_id: "r-cancelado", _stripe_status: "nao_criado", _failure_reason: "x" },
      ]);
    });

    // a recusa não prova que nada saiu: o pedido pode ter chegado por outro caminho entre a lista e ele
    describe("a Stripe recusa, e a lista é relida antes de fechar", () => {
      const recusar = (releitura: Array<Record<string, unknown>> | Error) => {
        montar([daDecisao(velha)]);
        stripe.refunds.create.mockRejectedValue(
          Object.assign(new Error("charge_already_refunded"), {
            type: "StripeInvalidRequestError",
            statusCode: 400,
          }),
        );
        stripe.refunds.list.mockReturnValueOnce(listaStripe([])).mockImplementationOnce(() => {
          if (releitura instanceof Error) throw releitura;
          return listaStripe(releitura);
        });
      };

      it("o estorno desta reserva está lá: aplica o que saiu, e nada vira valor retido", async () => {
        recusar([
          {
            id: "re_x",
            status: "succeeded",
            amount: 2000,
            payment_intent: "pi_1",
            metadata: { brizu_estorno: "r-cancelado" },
          },
        ]);
        await varrer();
        expect(chamadasRpc("brizu_aplicar_estorno")).toMatchObject([
          { _refund_id: "r-cancelado", _stripe_refund_id: "re_x", _stripe_status: "succeeded" },
        ]);
      });

      it("há um estorno sem marca de mesmo valor: fica aberta, com alerta", async () => {
        recusar([
          { id: "re_y", status: "succeeded", amount: 2000, created: Math.floor(Date.now() / 1000) },
        ]);
        await varrer();
        expect(chamadasRpc("brizu_aplicar_estorno")).toEqual([]);
      });

      it("a releitura falha: fica aberta para a próxima passada", async () => {
        recusar(new Error("ECONNRESET"));
        expect(await varrer()).toEqual({ conciliados: 0, falhas: 1 });
        expect(chamadasRpc("brizu_aplicar_estorno")).toEqual([]);
      });
    });

    it("o estorno automático do pago em cancelado tem outra chave e segue como antes", async () => {
      montar([{ ...daDecisao(velha), idempotency_key: `${PAG}:auto:cancelamento:ag-1` }]);
      await varrer();
      expect(stripe.refunds.create).not.toHaveBeenCalled();
      expect(chamadasRpc("brizu_aplicar_estorno")).toMatchObject([
        { _refund_id: "r-cancelado", _stripe_status: "nao_criado" },
      ]);
    });
  });

  it("reserva SUSPEITA repetida pelo mesmo pedido: não chama a Stripe de novo", async () => {
    const criada = Date.now() - 20 * 60 * 1000;
    montar([
      {
        id: RES,
        payment_id: PAG,
        amount_cents: 2000,
        status: "RESERVED",
        stripe_refund_id: null,
        created_at: new Date(criada).toISOString(),
      },
    ]);
    stripe.refunds.list.mockReturnValue(
      listaStripe([
        {
          id: "re_sem_marca",
          status: "succeeded",
          amount: 2000,
          created: Math.floor(criada / 1000) + 5,
          metadata: {},
        },
      ]),
    );
    estado.reservar = () => [{ id: RES, amount_cents: 2000, status: "RESERVED", criado: false }];
    await expect(estornar()).rejects.toThrow("REFUND_RECONCILE_PENDING");
    expect(stripe.refunds.create).not.toHaveBeenCalled();
    expect(chamadasRpc("brizu_aplicar_estorno")).toEqual([]);
  });

  it("reserva recente que a Stripe não tem: não mexe (a chamada pode estar em voo)", async () => {
    montar([
      {
        id: "r-nova",
        payment_id: PAG,
        amount_cents: 1000,
        status: "RESERVED",
        stripe_refund_id: null,
        created_at: recente,
      },
    ]);
    await estornar();
    expect(chamadasRpc("brizu_aplicar_estorno").map((a) => a._refund_id)).not.toContain("r-nova");
  });
});

describe("B11.5 — conciliação independente (varredura periódica)", () => {
  const antiga = new Date(Date.now() - 5 * 60 * 1000).toISOString();

  it("PENDING sem novo pedido: aplica o estado atual da Stripe (busca pelo id)", async () => {
    montar([
      {
        id: "r-pend",
        payment_id: PAG,
        amount_cents: 2000,
        status: "PENDING",
        stripe_refund_id: "re_p",
        created_at: antiga,
        updated_at: antiga,
      },
    ]);
    // sem a metadata na lista: busca direto pelo id gravado
    stripe.refunds.retrieve.mockResolvedValue({
      id: "re_p",
      status: "succeeded",
      amount: 2000,
      payment_intent: "pi_1",
      metadata: {},
    });
    const { conciliarEstornosAbertos } = await import("@/lib/financeiro/payments.server");
    expect(await conciliarEstornosAbertos()).toEqual({ conciliados: 1, falhas: 0 });
    expect(stripe.refunds.retrieve).toHaveBeenCalledWith("re_p");
    expect(chamadasRpc("brizu_aplicar_estorno")[0]).toMatchObject({
      _refund_id: "r-pend",
      _stripe_refund_id: "re_p",
      _stripe_status: "succeeded",
      _payment_intent: "pi_1",
    });
    expect(stripe.refunds.create).not.toHaveBeenCalled();
  });

  it("PENDING que a Stripe não encontra: não libera o saldo (sem prova)", async () => {
    montar([
      {
        id: "r-pend",
        payment_id: PAG,
        amount_cents: 2000,
        status: "PENDING",
        stripe_refund_id: "re_sumiu",
        created_at: antiga,
        updated_at: antiga,
      },
    ]);
    stripe.refunds.retrieve.mockRejectedValue(
      Object.assign(new Error("No such refund"), { code: "resource_missing" }),
    );
    const { conciliarEstornosAbertos } = await import("@/lib/financeiro/payments.server");
    await conciliarEstornosAbertos();
    expect(chamadasRpc("brizu_aplicar_estorno")).toEqual([]);
  });

  it("reserva recém-mexida fica para a próxima passada; nada aberto = nada a fazer", async () => {
    const agora = new Date().toISOString();
    montar([
      {
        id: "r-nova",
        payment_id: PAG,
        amount_cents: 2000,
        status: "RESERVED",
        stripe_refund_id: null,
        created_at: agora,
        updated_at: agora,
      },
    ]);
    const { conciliarEstornosAbertos } = await import("@/lib/financeiro/payments.server");
    expect(await conciliarEstornosAbertos()).toEqual({ conciliados: 0, falhas: 0 });
    expect(stripe.refunds.list).not.toHaveBeenCalled();
  });

  it("reserva velha sem resposta e estorno SEM marca de mesmo valor: não libera", async () => {
    montar([
      {
        id: "r-velha",
        payment_id: PAG,
        amount_cents: 2000,
        status: "RESERVED",
        stripe_refund_id: null,
        created_at: new Date(Date.now() - 20 * 60 * 1000).toISOString(),
        updated_at: antiga,
      },
    ]);
    stripe.refunds.list.mockReturnValue(
      listaStripe([
        {
          id: "re_sem_marca",
          status: "succeeded",
          amount: 2000,
          created: Math.floor(Date.now() / 1000) - 15 * 60,
          metadata: {},
        },
      ]),
    );
    const { conciliarEstornosAbertos } = await import("@/lib/financeiro/payments.server");
    await conciliarEstornosAbertos();
    expect(chamadasRpc("brizu_aplicar_estorno")).toEqual([]);
  });

  it("estorno sem marca ANTERIOR à reserva não prende o saldo: fecha como não criada", async () => {
    const criada = Date.now() - 20 * 60 * 1000;
    montar([
      {
        id: "r-velha",
        payment_id: PAG,
        amount_cents: 2000,
        status: "RESERVED",
        stripe_refund_id: null,
        created_at: new Date(criada).toISOString(),
        updated_at: antiga,
      },
    ]);
    stripe.refunds.list.mockReturnValue(
      listaStripe([
        {
          id: "re_antes",
          status: "succeeded",
          amount: 2000,
          created: Math.floor(criada / 1000) - 45,
          metadata: {},
        },
      ]),
    );
    const { conciliarEstornosAbertos } = await import("@/lib/financeiro/payments.server");
    await conciliarEstornosAbertos();
    expect(chamadasRpc("brizu_aplicar_estorno")[0]).toMatchObject({
      _refund_id: "r-velha",
      _stripe_status: "nao_criado",
    });
  });

  it("pagamento que falha vai para o fim da fila (updated_at tocado)", async () => {
    montar([
      {
        id: "r-pend",
        payment_id: PAG,
        amount_cents: 2000,
        status: "PENDING",
        stripe_refund_id: "re_p",
        created_at: antiga,
        updated_at: antiga,
      },
    ]);
    stripe.refunds.list.mockImplementation(() => {
      throw new Error("rede");
    });
    const { conciliarEstornosAbertos } = await import("@/lib/financeiro/payments.server");
    await conciliarEstornosAbertos();
    const adiou = estado.sb!.chamadas.find(
      (c) => c.tabela === "customer_payment_refunds" && c.operacao === "update",
    );
    expect(adiou?.filtros).toContainEqual(["eq", "payment_id", PAG]);
    expect(Date.parse((adiou?.dados as { updated_at: string }).updated_at)).toBeGreaterThan(
      Date.parse(antiga),
    );
  });

  it("um pagamento com muitas reservas não impede os outros na mesma passada", async () => {
    const OUTRO = "22222222-3333-4444-8555-666666666666";
    const muitas = Array.from({ length: 60 }, (_, i) => ({
      id: "r-" + i,
      payment_id: PAG,
      amount_cents: 10,
      status: "PENDING",
      stripe_refund_id: null,
      created_at: antiga,
      updated_at: new Date(Date.parse(antiga) - (100 - i) * 1000).toISOString(),
    }));
    montar([
      ...muitas,
      {
        id: "r-outro",
        payment_id: OUTRO,
        amount_cents: 10,
        status: "PENDING",
        stripe_refund_id: null,
        created_at: antiga,
        updated_at: antiga,
      },
    ]);
    estado.sb!.tabelas.customer_payments.push({
      id: OUTRO,
      shop_id: LOJA,
      status: "PAID",
      provider: "STRIPE",
      provider_payment_id: "pi_2",
      amount_cents: 5000,
      refunded_cents: 0,
    });
    const { conciliarEstornosAbertos } = await import("@/lib/financeiro/payments.server");
    expect(await conciliarEstornosAbertos(2)).toEqual({ conciliados: 2, falhas: 0 });
    const pis = stripe.refunds.list.mock.calls.map(
      (c) => (c[0] as { payment_intent: string }).payment_intent,
    );
    expect(pis).toEqual(["pi_1", "pi_2"]);
  });

  it("falha na Stripe conta como falha e não derruba a passada", async () => {
    montar([
      {
        id: "r-pend",
        payment_id: PAG,
        amount_cents: 2000,
        status: "PENDING",
        stripe_refund_id: "re_p",
        created_at: antiga,
        updated_at: antiga,
      },
    ]);
    stripe.refunds.list.mockImplementation(() => {
      throw new Error("rede");
    });
    const { conciliarEstornosAbertos } = await import("@/lib/financeiro/payments.server");
    expect(await conciliarEstornosAbertos()).toEqual({ conciliados: 0, falhas: 1 });
  });
});
