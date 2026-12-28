import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

/** R64: a plataforma vê a cobrança de quem deixou de ser a dona que a Stripe não confirmou como encerrada. */
const presas = vi.hoisted(() => vi.fn());
const desfeitos = vi.hoisted(() => vi.fn(async (): Promise<unknown> => ({ items: [] })));

vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => (opcoes: { component: () => ReactNode }) => ({ options: opcoes }),
}));
vi.mock("@tanstack/react-start", () => ({ useServerFn: <T,>(fn: T) => fn }));
vi.mock("@/lib/plataforma/billing-override.functions", () => ({
  listOverrides: async () => ({ items: [] }),
  listShopsForBilling: async () => ({ items: [] }),
  billingDashboard: async () => ({}),
  createOverride: vi.fn(),
  revokeOverride: vi.fn(),
  cobrancasDeQuemSaiu: presas,
  listCasosDoTesteGratis: async () => ({ items: [] }),
  listPlanosDesfeitos: desfeitos,
}));

vi.mock("@/lib/plataforma/devolucao-do-plano.functions", () => ({
  mensalidadesDaLoja: vi.fn(),
  devolverMensalidadeDaLoja: vi.fn(),
}));

afterEach(cleanup);

const m = (await import("@/routes/_authenticated/platform.billing")) as unknown as {
  Route: { options: { component: () => ReactNode } };
};
const Pagina = m.Route.options.component;

function abrir() {
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <Pagina />
    </QueryClientProvider>,
  );
}

describe("Plataforma: pagamento do plano devolvido ou contestado", () => {
  const caso = {
    id: "1",
    shopId: "loja-1",
    loja: "Salão da Bia",
    semPlano: true,
    motivo: "estorno_total",
    detalhe: null,
    assinatura: "sub_123",
    cancelamentoPendente: false,
    erro: null,
    em: "2026-12-26T12:00:00Z",
  };

  it("diz que o acesso caiu, por quê, e abre a concessão já com o estabelecimento", async () => {
    presas.mockResolvedValue({ items: [] });
    desfeitos.mockResolvedValueOnce({ items: [caso] });
    abrir();
    expect(await screen.findByText(/devolvido por inteiro · sem plano agora/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Conceder plano a Salão da Bia" }));
    expect(await screen.findByDisplayValue("Cortesia depois de devolver o pagamento")).toBeTruthy();
  });

  it("perda de período anterior mostra valor e período, sem oferecer concessão a quem tem plano", async () => {
    presas.mockResolvedValue({ items: [] });
    const detalhe = "R$ 99,00, período de 01/10/2026 a 01/11/2026";
    desfeitos.mockResolvedValueOnce({
      items: [{ ...caso, semPlano: false, motivo: "perda_de_periodo_anterior", detalhe }],
    });
    abrir();
    expect(await screen.findByText(detalhe)).toBeTruthy();
    expect(screen.getByText(/período anterior · com plano agora/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Conceder plano a/ })).toBeNull();
  });

  it("cancelamento sem confirmação da Stripe aparece como pendente, com o código e o erro", async () => {
    presas.mockResolvedValue({ items: [] });
    desfeitos.mockResolvedValueOnce({
      items: [{ ...caso, cancelamentoPendente: true, erro: "StripeConnectionError" }],
    });
    abrir();
    const aviso = await screen.findByRole("alert");
    expect(aviso.textContent).toContain("sub_123");
    expect(aviso.textContent).toContain("StripeConnectionError");
  });

  it("não conseguiu ler: diz isso", async () => {
    presas.mockResolvedValue({ items: [] });
    desfeitos.mockRejectedValueOnce(new Error("fora do ar"));
    abrir();
    expect((await screen.findByRole("alert")).textContent).toContain("devolvidos ou contestados");
  });
});

describe("Plataforma: cobrança de quem deixou de ser a dona", () => {
  it("mostra o estabelecimento, o código na Stripe, o erro e o que fazer", async () => {
    presas.mockResolvedValue({
      items: [
        {
          shop_id: "loja-1",
          loja: "Salão da Bia",
          anterior: "ana",
          ambiente: "live",
          tipo: "assinatura",
          referencia: "sub_123",
          tentativas: 3,
          ultimo_erro: "StripeConnectionError",
          criada_em: "2026-12-25T12:00:00Z",
        },
      ],
    });
    abrir();
    const aviso = await screen.findByRole("alert");
    expect(within(aviso).getByText("Salão da Bia")).toBeTruthy();
    expect(within(aviso).getByText("sub_123")).toBeTruthy();
    expect(aviso.textContent).toContain("3 tentativas");
    expect(aviso.textContent).toContain("StripeConnectionError");
    expect(aviso.textContent).toContain("cancele a assinatura");
  });

  it("sem pendência, nenhum aviso", async () => {
    presas.mockResolvedValue({ items: [] });
    abrir();
    await vi.waitFor(() => expect(presas).toHaveBeenCalled());
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("não conseguiu conferir: diz isso, em vez de parecer que está tudo certo", async () => {
    presas.mockRejectedValue(new Error("fora do ar"));
    abrir();
    expect((await screen.findByRole("alert")).textContent).toContain("Não foi possível conferir");
  });
});
