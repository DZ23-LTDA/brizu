/** R64: quem deixou de ser a dona vê as próprias faturas, e só elas (Stripe e banco simulados). */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { makeSupabaseMock } from "../setup/supabase-mock";

const estado = vi.hoisted(() => ({
  sb: null as null | ReturnType<typeof import("../setup/supabase-mock").makeSupabaseMock>,
  listar: vi.fn(),
}));
vi.mock("@/integrations/supabase/client.server", () => ({
  get supabaseAdmin() {
    return estado.sb;
  },
}));
vi.mock("@/lib/infra/logger", () => ({ logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn() } }));
vi.mock("@/lib/financeiro/stripe.server", () => ({
  createStripeClient: () => ({ invoices: { list: estado.listar } }),
}));
const { lerFaturasAnteriores } = await import("@/lib/financeiro/billing/faturas-anteriores.server");

const linha = (user: string, loja: string, sub: string, cliente = `cus_${user}`) => ({
  user_id: user,
  shop_id: loja,
  stripe_subscription_id: sub,
  stripe_customer_id: cliente,
  environment: "sandbox",
  created_at: "2026-01-01T00:00:00Z",
});
function banco(linhas: Record<string, unknown>[]) {
  estado.sb = makeSupabaseMock(
    {
      stripe_subscriptions: linhas,
      shops: [
        { id: "vendida", owner_id: "bia" },
        { id: "da-ana", owner_id: "ana" },
      ],
    },
    { gravar: true },
  );
}
const pedidas = () =>
  estado.listar.mock.calls.map(([p]) => (p as { subscription: string }).subscription);

beforeEach(() => {
  estado.listar.mockReset().mockResolvedValue({
    data: [
      { id: "in_1", created: 1_765_000_000, amount_paid: 10990, invoice_pdf: "https://pdf/1" },
      { id: "in_2", created: 1_768_000_000, amount_paid: 10990, invoice_pdf: "https://pdf/2" },
      { id: "in_zero", created: 1_769_000_000, amount_paid: 0, invoice_pdf: "https://pdf/0" },
    ],
  });
});

describe("faturas de assinaturas anteriores", () => {
  it("só as que ela contratou, só da loja que já não é dela; a mais nova primeiro", async () => {
    banco([
      linha("ana", "vendida", "sub_ana"),
      linha("ana", "da-ana", "sub_loja_atual"),
      linha("bia", "vendida", "sub_bia"),
    ]);
    const r = await lerFaturasAnteriores("ana", "sandbox");
    expect(pedidas()).toEqual(["sub_ana"]);
    expect(r.faturas.map((f) => f.id)).toEqual(["in_2", "in_1"]);
    expect(r).toMatchObject({ falhou: false, comOSuporte: false, incompleta: false });
  });

  it("ataque: a nova dona não vê as faturas da anterior", async () => {
    banco([linha("ana", "vendida", "sub_ana")]);
    expect((await lerFaturasAnteriores("bia", "sandbox")).faturas).toEqual([]);
    expect(estado.listar).not.toHaveBeenCalled();
  });

  it("cadastro que também é de outra pessoa: não abre, e manda para o suporte", async () => {
    banco([
      linha("ana", "vendida", "sub_ana", "cus_junto"),
      linha("bia", "vendida", "sub_bia", "cus_junto"),
    ]);
    expect(await lerFaturasAnteriores("ana", "sandbox")).toEqual({
      faturas: [],
      falhou: false,
      comOSuporte: true,
      incompleta: false,
    });
    expect(estado.listar).not.toHaveBeenCalled();
  });

  it("mais faturas ou mais assinaturas do que cabem: diz que a lista está incompleta", async () => {
    banco([linha("ana", "vendida", "sub_ana")]);
    estado.listar.mockResolvedValueOnce({ data: [], has_more: true });
    expect(await lerFaturasAnteriores("ana", "sandbox")).toMatchObject({ incompleta: true });
    banco(Array.from({ length: 11 }, (_, i) => linha("ana", "vendida", `sub_${i}`)));
    expect(await lerFaturasAnteriores("ana", "sandbox")).toMatchObject({ incompleta: true });
  });

  it("Stripe fora do ar: diz que falhou, em vez de parecer que não há fatura", async () => {
    banco([linha("ana", "vendida", "sub_ana")]);
    estado.listar.mockRejectedValue(Object.assign(new Error("x"), { type: "StripeAPIError" }));
    expect(await lerFaturasAnteriores("ana", "sandbox")).toMatchObject({ falhou: true });
  });
});
