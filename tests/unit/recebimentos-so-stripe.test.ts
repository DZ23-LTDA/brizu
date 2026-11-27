/**
 * Recebimentos das lojas: SÓ Stripe Connect (Express), com cartão e Pix.
 * A Woovi saiu dos recebimentos em 2026-11-27.
 *
 * Prova por COMPORTAMENTO (Stripe e banco simulados):
 *  - o onboarding pede a capacidade `pix_payments` também para conta que já
 *    existia, e não pede de novo quando ela já está ativa ou em análise;
 *  - uma recusa do Pix pela Stripe NÃO derruba o onboarding (o cartão segue);
 *  - o `accounts.create` continua com os mesmos parâmetros (mesma chave de
 *    idempotência exige o mesmo corpo);
 *  - estorno de linha antiga WOOVI é recusado sem tocar no banco (antes virava
 *    "estorno pendente" sem nada ter sido pedido a ninguém);
 *  - estorno Stripe fica fechado (sem chamar a Stripe) até existir a cobrança
 *    de cliente final pela conta Connect; o LOCAL respeita o saldo e a corrida;
 *  - a chave Pix da subconta não é mais gravada.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

/* ------------------------------ banco simulado --------------------------- */

type Chamada = { tabela: string; op: string; args: unknown[] };
const banco = {
  linhas: {} as Record<string, Record<string, unknown> | null>,
  chamadas: [] as Chamada[],
  /** linhas que um UPDATE condicional encontra (0 = perdeu a corrida) */
  linhasAtualizadas: 1,
  /** erro devolvido pelo maybeSingle (falha de leitura do banco) */
  erroLeitura: null as { message: string } | null,
};

function construtor(tabela: string) {
  const resultado = () => ({ data: banco.linhas[tabela] ?? null, error: null });
  const q: Record<string, unknown> = {};
  for (const op of ["select", "eq", "is", "order", "limit", "gte", "lte", "upsert", "update"]) {
    q[op] = (...args: unknown[]) => {
      banco.chamadas.push({ tabela, op, args });
      return q;
    };
  }
  q.maybeSingle = async () =>
    banco.erroLeitura ? { data: null, error: banco.erroLeitura } : resultado();
  q.then = (ok: (v: unknown) => unknown, erro?: (e: unknown) => unknown) =>
    Promise.resolve(
      banco.erroLeitura
        ? { data: null, error: banco.erroLeitura }
        : {
            data: Array.from({ length: banco.linhasAtualizadas }, () => ({ id: "x" })),
            error: null,
          },
    ).then(ok, erro);
  return q;
}

vi.mock("@/integrations/supabase/client.server", () => ({
  supabaseAdmin: { from: (tabela: string) => construtor(tabela) },
}));

/* ------------------------------ Stripe simulada -------------------------- */

const stripe = {
  accounts: {
    create: vi.fn(),
    retrieve: vi.fn(),
    update: vi.fn(),
    createLoginLink: vi.fn(),
  },
  accountLinks: { create: vi.fn() },
  refunds: { create: vi.fn() },
};

vi.mock("stripe", () => ({
  default: class {
    constructor() {
      return stripe;
    }
  },
}));

const LOJA = "11111111-1111-4111-8111-111111111111";
const PAGAMENTO = "22222222-2222-4222-8222-222222222222";

beforeEach(() => {
  vi.clearAllMocks();
  banco.linhas = {};
  banco.chamadas = [];
  banco.linhasAtualizadas = 1;
  banco.erroLeitura = null;
  process.env.STRIPE_SECRET_KEY = "sk_test_simulado";
  stripe.accountLinks.create.mockResolvedValue({ url: "https://connect.stripe.com/setup/e/x" });
});

/* --------------------------------- Pix ----------------------------------- */

describe("Pix na conta Express — capacidade pix_payments", () => {
  it("conta antiga sem Pix: o onboarding pede a capacidade e devolve o link", async () => {
    banco.linhas.tenant_payment_accounts = {
      shop_id: LOJA,
      stripe_connected_account_id: "acct_antiga",
      stripe_status: "ACTIVE",
    };
    stripe.accounts.retrieve.mockResolvedValue({ id: "acct_antiga", capabilities: {} });
    stripe.accounts.update.mockResolvedValue({ id: "acct_antiga" });

    const { stripeConnectOnboarding } = await import("@/lib/quest/payments.server");
    const r = await stripeConnectOnboarding(LOJA, "Loja Teste");

    expect(r.url).toBe("https://connect.stripe.com/setup/e/x");
    expect(stripe.accounts.create).not.toHaveBeenCalled();
    expect(stripe.accounts.update).toHaveBeenCalledTimes(1);
    expect(stripe.accounts.update).toHaveBeenCalledWith("acct_antiga", {
      capabilities: { pix_payments: { requested: true } },
    });
  });

  it.each(["active", "pending"])("Pix já %s: não pede de novo", async (estado) => {
    banco.linhas.tenant_payment_accounts = {
      shop_id: LOJA,
      stripe_connected_account_id: "acct_x",
    };
    stripe.accounts.retrieve.mockResolvedValue({
      id: "acct_x",
      capabilities: { pix_payments: estado },
    });

    const { requestPixCapability } = await import("@/lib/quest/payments.server");
    const { default: Stripe } = await import("stripe");
    const r = await requestPixCapability(new Stripe("sk_test_simulado"), "acct_x", LOJA);

    expect(r).toBe("already");
    expect(stripe.accounts.update).not.toHaveBeenCalled();
  });

  it("Pix inactive (pedido antes e parado em pendência): pede de novo", async () => {
    stripe.accounts.retrieve.mockResolvedValue({
      id: "acct_x",
      capabilities: { pix_payments: "inactive" },
    });
    stripe.accounts.update.mockResolvedValue({ id: "acct_x" });

    const { requestPixCapability } = await import("@/lib/quest/payments.server");
    const { default: Stripe } = await import("stripe");
    expect(await requestPixCapability(new Stripe("sk"), "acct_x", LOJA)).toBe("requested");
    expect(stripe.accounts.update).toHaveBeenCalledTimes(1);
  });

  it("conta já cadastrada e sem pendência: abre o Express Dashboard (login link)", async () => {
    banco.linhas.tenant_payment_accounts = {
      shop_id: LOJA,
      stripe_connected_account_id: "acct_ativa",
      stripe_status: "ACTIVE",
    };
    stripe.accounts.retrieve.mockResolvedValue({
      id: "acct_ativa",
      details_submitted: true,
      requirements: { currently_due: [] },
      capabilities: { pix_payments: "active" },
    });
    stripe.accounts.createLoginLink.mockResolvedValue({
      url: "https://connect.stripe.com/express/acct_ativa/abc",
    });
    const { stripeConnectOnboarding } = await import("@/lib/quest/payments.server");
    const r = await stripeConnectOnboarding(LOJA, "Loja Teste");
    expect(r.url).toBe("https://connect.stripe.com/express/acct_ativa/abc");
    expect(stripe.accounts.createLoginLink).toHaveBeenCalledWith("acct_ativa");
    expect(stripe.accountLinks.create).not.toHaveBeenCalled();
  });

  it("cadastro enviado mas com pendência: volta ao onboarding (não ao Dashboard)", async () => {
    banco.linhas.tenant_payment_accounts = {
      shop_id: LOJA,
      stripe_connected_account_id: "acct_pend",
    };
    stripe.accounts.retrieve.mockResolvedValue({
      id: "acct_pend",
      details_submitted: true,
      requirements: { currently_due: ["external_account"] },
      capabilities: { pix_payments: "pending" },
    });
    const { stripeConnectOnboarding } = await import("@/lib/quest/payments.server");
    await stripeConnectOnboarding(LOJA, "Loja Teste");
    expect(stripe.accountLinks.create).toHaveBeenCalledWith(
      expect.objectContaining({ account: "acct_pend", type: "account_onboarding" }),
    );
    expect(stripe.accounts.createLoginLink).not.toHaveBeenCalled();
  });

  it("a Stripe recusa o Pix: o onboarding NÃO cai, a loja segue com cartão", async () => {
    banco.linhas.tenant_payment_accounts = {
      shop_id: LOJA,
      stripe_connected_account_id: "acct_sem_pix",
    };
    stripe.accounts.retrieve.mockResolvedValue({ id: "acct_sem_pix", capabilities: {} });
    stripe.accounts.update.mockRejectedValue(new Error("pix_payments is not available"));

    const { stripeConnectOnboarding } = await import("@/lib/quest/payments.server");
    const r = await stripeConnectOnboarding(LOJA, "Loja Teste");

    expect(r.url).toBe("https://connect.stripe.com/setup/e/x");
    expect(stripe.accountLinks.create).toHaveBeenCalledTimes(1);
  });

  it("falha ao LER a conta também não derruba (devolve 'failed')", async () => {
    stripe.accounts.retrieve.mockRejectedValue(new Error("rede"));
    const { requestPixCapability } = await import("@/lib/quest/payments.server");
    const { default: Stripe } = await import("stripe");
    expect(await requestPixCapability(new Stripe("sk"), "acct_x", LOJA)).toBe("failed");
    expect(stripe.accounts.update).not.toHaveBeenCalled();
  });

  it("o accounts.create NÃO mudou de corpo (mesma idempotencyKey exige o mesmo corpo)", () => {
    const src = readFileSync(resolve(process.cwd(), "src/lib/quest/payments.server.ts"), "utf8");
    const inicio = src.indexOf("stripe.accounts.create(");
    const trecho = src.slice(inicio, src.indexOf("{ idempotencyKey }", inicio));
    expect(trecho).toContain(
      "capabilities: { card_payments: { requested: true }, transfers: { requested: true } }",
    );
    expect(trecho).not.toContain("pix_payments");
  });
});

/* -------------------------------- estorno -------------------------------- */

describe("Estorno de linha antiga WOOVI", () => {
  it("é recusado e não grava nada em customer_payments", async () => {
    banco.linhas.customer_payments = {
      id: PAGAMENTO,
      shop_id: LOJA,
      amount_cents: 5000,
      status: "PAID",
      provider: "WOOVI",
      method: "PIX",
      created_at: "2026-11-01T10:00:00Z",
    };
    const { requestRefund } = await import("@/lib/quest/payments.server");

    await expect(requestRefund(PAGAMENTO, undefined)).rejects.toThrow(
      "PAYMENT_PROVIDER_NOT_SUPPORTED",
    );
    expect(banco.chamadas.filter((c) => c.op === "update" || c.op === "upsert")).toEqual([]);
    expect(stripe.refunds.create).not.toHaveBeenCalled();
  });

  it("estorno LOCAL continua registrado como devolvido", async () => {
    banco.linhas.customer_payments = {
      id: PAGAMENTO,
      shop_id: LOJA,
      amount_cents: 5000,
      refunded_cents: 0,
      status: "PAID",
      provider: "LOCAL",
      method: "LOCAL",
      created_at: "2026-11-01T10:00:00Z",
    };
    const { requestRefund } = await import("@/lib/quest/payments.server");
    expect(await requestRefund(PAGAMENTO, undefined)).toEqual({ status: "REFUNDED" });
    const upd = banco.chamadas.find((c) => c.tabela === "customer_payments" && c.op === "update");
    expect(upd?.args[0]).toMatchObject({ refunded_cents: 5000, status: "REFUNDED" });
  });

  it("trava o saldo: a gravação é condicional ao valor já devolvido que foi lido", async () => {
    banco.linhas.customer_payments = {
      id: PAGAMENTO,
      shop_id: LOJA,
      amount_cents: 5000,
      refunded_cents: 0,
      status: "PAID",
      provider: "LOCAL",
      method: "LOCAL",
      created_at: "2026-11-01T10:00:00Z",
    };
    const { requestRefund } = await import("@/lib/quest/payments.server");
    await requestRefund(PAGAMENTO, 1000);
    const i = banco.chamadas.findIndex(
      (c) => c.tabela === "customer_payments" && c.op === "update",
    );
    expect(banco.chamadas[i + 2]).toMatchObject({ op: "eq", args: ["refunded_cents", 0] });
  });
});

describe("Estorno: Stripe fechado, saldo e corrida no LOCAL", () => {
  const linha = (extra: Record<string, unknown> = {}) => ({
    id: PAGAMENTO,
    shop_id: LOJA,
    amount_cents: 5000,
    refunded_cents: 3000,
    status: "PARTIALLY_REFUNDED",
    provider: "LOCAL",
    method: "LOCAL",
    created_at: "2026-11-01T10:00:00Z",
    ...extra,
  });

  it("Stripe: recusado sem chamar a Stripe e sem gravar (até a cobrança de cliente final existir)", async () => {
    banco.linhas.customer_payments = linha({ provider: "STRIPE", provider_payment_id: "pi_1" });
    banco.linhas.tenant_payment_accounts = { shop_id: LOJA, stripe_connected_account_id: "acct_1" };
    const { requestRefund } = await import("@/lib/quest/payments.server");
    await expect(requestRefund(PAGAMENTO, 1000)).rejects.toThrow("REFUND_STRIPE_NOT_AVAILABLE");
    expect(stripe.refunds.create).not.toHaveBeenCalled();
    expect(banco.chamadas.filter((c) => c.op === "update" || c.op === "upsert")).toEqual([]);
  });

  it("pedido acima do SALDO (não do valor cheio) é recusado", async () => {
    banco.linhas.customer_payments = linha();
    const { requestRefund } = await import("@/lib/quest/payments.server");
    await expect(requestRefund(PAGAMENTO, 2500)).rejects.toThrow("INVALID_REFUND_AMOUNT");
    expect(banco.chamadas.filter((c) => c.op === "update")).toEqual([]);
  });

  it("sem valor: registra o saldo restante e fecha como devolvido", async () => {
    banco.linhas.customer_payments = linha();
    const { requestRefund } = await import("@/lib/quest/payments.server");
    expect(await requestRefund(PAGAMENTO, undefined)).toEqual({ status: "REFUNDED" });
    const upd = banco.chamadas.find((c) => c.tabela === "customer_payments" && c.op === "update");
    expect(upd?.args[0]).toMatchObject({ refunded_cents: 5000, status: "REFUNDED" });
  });

  it("outro registro gravou no meio: falha alto em vez de somar por cima", async () => {
    banco.linhas.customer_payments = linha();
    banco.linhasAtualizadas = 0;
    const { requestRefund } = await import("@/lib/quest/payments.server");
    await expect(requestRefund(PAGAMENTO, 1000)).rejects.toThrow(
      "REFUND_PERSIST_FAILED:concurrent_refund",
    );
  });

  it("falha de LEITURA do banco não vira 'pagamento inexistente'", async () => {
    banco.erroLeitura = { message: "connection reset" };
    const { requestRefund, getPaymentRaw } = await import("@/lib/quest/payments.server");
    await expect(getPaymentRaw(PAGAMENTO)).rejects.toThrow("PAYMENT_READ_FAILED");
    await expect(requestRefund(PAGAMENTO, 1000)).rejects.toThrow("PAYMENT_READ_FAILED");
    expect(banco.chamadas.filter((c) => c.op === "update")).toEqual([]);
  });

  it("falha de leitura da conta: o onboarding NÃO cria conta na Stripe", async () => {
    banco.erroLeitura = { message: "connection reset" };
    const { stripeConnectOnboarding, getPaymentSettings } =
      await import("@/lib/quest/payments.server");
    await expect(stripeConnectOnboarding(LOJA, "Loja Teste")).rejects.toThrow(
      "PAYMENT_ACCOUNT_READ_FAILED",
    );
    await expect(getPaymentSettings(LOJA)).rejects.toThrow("PAYMENT_ACCOUNT_READ_FAILED");
    expect(stripe.accounts.create).not.toHaveBeenCalled();
    expect(stripe.accountLinks.create).not.toHaveBeenCalled();
  });

  it("falha de leitura da lista: erro, nunca 'nenhum recebimento'", async () => {
    banco.erroLeitura = { message: "schema cache" };
    const { listPayments } = await import("@/lib/quest/payments.server");
    await expect(listPayments(LOJA, {})).rejects.toThrow("PAYMENT_LIST_READ_FAILED");
  });

  it("a rota responde 409 com código estável para estorno indisponível", () => {
    const rota = readFileSync(
      resolve(process.cwd(), "src/routes/api/payments/$paymentId/refund.ts"),
      "utf8",
    );
    expect(rota).toContain('msg === "PAYMENT_PROVIDER_NOT_SUPPORTED"');
    expect(rota).toContain('msg === "REFUND_STRIPE_NOT_AVAILABLE"');
    expect(rota).toContain("refund_provider_not_supported");
    expect(rota).toContain("refund_stripe_not_available");
  });
});

/* ------------------------------- settings -------------------------------- */

describe("Configurações de recebimento sem a Woovi", () => {
  it("a chave Pix da subconta não é mais gravada nem devolvida", async () => {
    banco.linhas.tenant_payment_accounts = { shop_id: LOJA, stripe_status: "ACTIVE" };
    const { updatePaymentSettings } = await import("@/lib/quest/payments.server");

    const r = await updatePaymentSettings(LOJA, {
      cardEnabled: true,
      // um navegador antigo ainda pode mandar o campo
      ...({ pixKey: "chave@exemplo.com" } as Record<string, unknown>),
    });

    const gravado = banco.chamadas.find((c) => c.op === "upsert")?.args[0] as Record<
      string,
      unknown
    >;
    expect(gravado).toMatchObject({ shop_id: LOJA, card_enabled: true });
    expect(Object.keys(gravado).some((k) => k.includes("woovi") || k.includes("pix_key"))).toBe(
      false,
    );
    expect(Object.keys(r).some((k) => /woovi/i.test(k))).toBe(false);
    expect(r.stripeStatus).toBe("ACTIVE");
  });

  it("a rota da subconta Woovi e o cliente dela saíram", () => {
    const raiz = process.cwd();
    expect(
      existsSync(resolve(raiz, "src/routes/api/shops/$shopId/payments/woovi/subaccount.ts")),
    ).toBe(false);
    const api = readFileSync(resolve(raiz, "src/lib/payments-api.ts"), "utf8");
    const contrato = readFileSync(
      resolve(raiz, "src/lib/contracts/payments-core.contract.ts"),
      "utf8",
    );
    const rota = readFileSync(
      resolve(raiz, "src/routes/api/shops/$shopId/payments/settings.ts"),
      "utf8",
    );
    expect(api).not.toMatch(/woovi/i);
    expect(contrato).not.toMatch(/createWooviSubaccount|wooviStatus|wooviPixKeyLast4/);
    expect(rota).not.toMatch(/pixKey/);
  });
});
