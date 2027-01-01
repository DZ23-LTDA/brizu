/** Histórico Recente: só quem contratou vê as próprias faturas, com a situação certa (Stripe e banco simulados). */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { makeSupabaseMock } from "../setup/supabase-mock";

const estado = vi.hoisted(() => ({
  sb: null as null | ReturnType<typeof import("../setup/supabase-mock").makeSupabaseMock>,
  listar: vi.fn(),
  pagamentos: vi.fn(),
  intencao: vi.fn(),
}));
vi.mock("@/integrations/supabase/client.server", () => ({
  get supabaseAdmin() {
    return estado.sb;
  },
}));
vi.mock("@/lib/financeiro/stripe.server", () => ({
  createStripeClient: () => ({
    // como o SDK: a lista é percorrida página a página com for await
    invoices: {
      list: async function* (p: unknown) {
        yield* ((await estado.listar(p)) as { data: unknown[] }).data;
      },
    },
    invoicePayments: { list: estado.pagamentos },
    paymentIntents: { retrieve: estado.intencao },
  }),
}));
const { lerCobrancasDoPlano } = await import("@/lib/financeiro/billing/cobrancas-do-plano.server");

const linha = (user: string, loja: string, sub: string, cliente = `cus_${user}`) => ({
  id: `${user}-${sub}`,
  user_id: user,
  shop_id: loja,
  stripe_subscription_id: sub,
  stripe_customer_id: cliente,
  environment: "sandbox",
  updated_at: "2026-01-01T00:00:00Z",
});
/** ana é dona da loja A; bia é dona da loja B; caio é sócio da loja A. */
function banco(linhas: Record<string, unknown>[]) {
  const donas: Record<string, string> = { "loja-a": "ana", "loja-b": "bia" };
  estado.sb = makeSupabaseMock(
    { stripe_subscriptions: linhas },
    {
      gravar: true,
      rpc: {
        is_shop_primary_owner: (args: unknown) => {
          const a = args as { _shop_id: string; _user_id: string };
          return { data: donas[a._shop_id] === a._user_id, error: null };
        },
      },
    },
  );
}
const fatura = (id: string, status: string, created: number, extra: object = {}) => ({
  id,
  status,
  created,
  total: 10990,
  amount_paid: status === "paid" ? 10990 : 0,
  currency: "brl",
  hosted_invoice_url: `https://invoice.stripe.com/${id}`,
  ...extra,
});
const pedidas = () =>
  estado.listar.mock.calls.map(([p]) => (p as { subscription: string }).subscription);

/** fatura -> o que o pagamento dela diz */
let intencoes: Record<string, object> = {};
beforeEach(() => {
  intencoes = {};
  estado.listar.mockReset().mockResolvedValue({ data: [] });
  estado.pagamentos.mockReset().mockImplementation(async function* (p: { invoice: string }) {
    yield { payment: { payment_intent: `pi_${p.invoice}` } };
  });
  estado.intencao
    .mockReset()
    .mockImplementation((id: string) =>
      Promise.resolve(intencoes[id.slice(3)] ?? { latest_charge: null }),
    );
});

describe("cobranças do plano", () => {
  const LINHAS = [linha("ana", "loja-a", "sub_a"), linha("bia", "loja-b", "sub_b")];

  it("nenhum limite esconde cobrança: 6ª assinatura, depois de 20 faturas sem valor", async () => {
    banco([1, 2, 3, 4, 5, 6].map((n) => linha("ana", "loja-a", `sub_${n}`)));
    const zeradas = Array.from({ length: 20 }, (_, i) =>
      fatura(`z${i}`, "paid", 100, { total: 0 }),
    );
    estado.listar.mockImplementation((p: { subscription: string }) =>
      Promise.resolve({
        data: p.subscription === "sub_6" ? [...zeradas, fatura("real", "paid", 1)] : [],
      }),
    );
    const r = await lerCobrancasDoPlano("loja-a", "ana", "sandbox");
    expect(r).toMatchObject({ situacao: "ok", cobrancas: [{ id: "real" }] });
  });

  it("ATAQUE: a dona da loja A não obtém fatura da loja B", async () => {
    banco(LINHAS);
    expect(await lerCobrancasDoPlano("loja-b", "ana", "sandbox")).toEqual({
      situacao: "so_quem_contratou",
    });
    expect(estado.listar).not.toHaveBeenCalled();
  });

  it("sócio que não contratou: nada da Stripe, e a tela sabe dizer por quê", async () => {
    banco(LINHAS);
    expect(await lerCobrancasDoPlano("loja-a", "caio", "sandbox")).toEqual({
      situacao: "so_quem_contratou",
    });
    expect(estado.listar).not.toHaveBeenCalled();
  });

  it("dona nova de loja que outra pessoa paga: também não vê", async () => {
    banco([linha("antiga", "loja-a", "sub_velha")]);
    expect(await lerCobrancasDoPlano("loja-a", "ana", "sandbox")).toEqual({
      situacao: "so_quem_contratou",
    });
    expect(estado.listar).not.toHaveBeenCalled();
  });

  it("dona sem assinatura nenhuma: lista vazia", async () => {
    banco([]);
    expect(await lerCobrancasDoPlano("loja-a", "ana", "sandbox")).toEqual({
      situacao: "ok",
      cobrancas: [],
    });
  });

  it("cada situação vem da fatura e do pagamento; rascunho e valor zero não aparecem", async () => {
    banco(LINHAS);
    estado.listar.mockResolvedValue({
      data: [
        fatura("paga", "paid", 900),
        fatura("devolvida", "paid", 800),
        fatura("parte", "paid", 700),
        fatura("recusada", "open", 600),
        fatura("aberta", "open", 500),
        fatura("rascunho", "draft", 1000),
        fatura("zero", "paid", 950, { total: 0 }),
      ],
    });
    intencoes = {
      paga: { latest_charge: { amount_refunded: 0, amount_captured: 10990 } },
      devolvida: { latest_charge: { amount_refunded: 10990, amount_captured: 10990 } },
      parte: { latest_charge: { amount_refunded: 500, amount_captured: 10990 } },
      recusada: { last_payment_error: { code: "card_declined" } },
    };
    const r = await lerCobrancasDoPlano("loja-a", "ana", "sandbox");
    expect(pedidas()).toEqual(["sub_a"]);
    expect(r.situacao === "ok" && r.cobrancas.map((c) => [c.id, c.situacao])).toEqual([
      ["paga", "paga"],
      ["devolvida", "devolvida"],
      ["parte", "devolvida_em_parte"],
      ["recusada", "recusada"],
      ["aberta", "em_aberto"],
    ]);
  });

  it("cancelada vem sem consultar pagamento; link fora de https não sai", async () => {
    banco(LINHAS);
    estado.listar.mockResolvedValue({
      data: [fatura("c", "void", 1, { hosted_invoice_url: "javascript:alert(1)" })],
    });
    expect(await lerCobrancasDoPlano("loja-a", "ana", "sandbox")).toMatchObject({
      cobrancas: [{ situacao: "cancelada", link: null, valorCentavos: 10990, moeda: "brl" }],
    });
    expect(estado.pagamentos).not.toHaveBeenCalled();
  });

  it("cadastro que também é de outra pessoa: nenhuma fatura", async () => {
    banco([
      linha("ana", "loja-a", "sub_a", "cus_junto"),
      linha("bia", "loja-a", "sub_b", "cus_junto"),
    ]);
    expect(await lerCobrancasDoPlano("loja-a", "ana", "sandbox")).toEqual({
      situacao: "ok",
      cobrancas: [],
    });
    expect(estado.listar).not.toHaveBeenCalled();
  });

  it("nada do cartão, do cliente nem da assinatura vai para o navegador", async () => {
    banco(LINHAS);
    estado.listar.mockResolvedValue({
      data: [
        fatura("paga", "paid", 900, { customer: "cus_ana", customer_email: "ana@teste.invalid" }),
      ],
    });
    intencoes = {
      paga: {
        payment_method: "pm_segredo",
        latest_charge: {
          amount_refunded: 0,
          amount_captured: 10990,
          payment_method_details: { card: { brand: "visa", last4: "4242", fingerprint: "fp" } },
          billing_details: { name: "Ana" },
        },
      },
    };
    const r = await lerCobrancasDoPlano("loja-a", "ana", "sandbox");
    expect(r.situacao === "ok" && Object.keys(r.cobrancas[0]!).sort()).toEqual([
      "id",
      "link",
      "moeda",
      "quando",
      "situacao",
      "valorCentavos",
    ]);
    expect(JSON.stringify(r)).not.toMatch(/4242|visa|fp|pm_segredo|cus_|Ana|@/);
  });

  it("Stripe fora do ar: erro, nunca lista vazia", async () => {
    banco(LINHAS);
    estado.listar.mockRejectedValue(new Error("caiu"));
    await expect(lerCobrancasDoPlano("loja-a", "ana", "sandbox")).rejects.toThrow("caiu");
  });
});
