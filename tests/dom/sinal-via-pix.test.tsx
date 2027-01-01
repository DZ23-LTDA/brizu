import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { RamosDaTelaProvider } from "@/hooks/use-texto-do-ramo";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/*
 * Sinal via Pix com 1 clique (frente G3): o componente lê e grava a política
 * DEPOSIT pela API de recebimentos. Ligar manda DEPOSIT/PERCENTAGE/30 com o Pix
 * ligado; desligar manda NONE; com a conta Stripe inativa, avisa que o sinal só
 * é cobrado com ela ativa; leitura que falha não vira "desligado".
 */
const estado = vi.hoisted(() => ({
  config: null as null | Record<string, unknown>,
  falhaLeitura: null as null | string,
  gravacoes: [] as Array<Record<string, unknown>>,
}));

vi.mock("@/lib/financeiro/payments-api", () => ({
  paymentsClient: {
    getSettings: async () => {
      if (estado.falhaLeitura) throw new Error(estado.falhaLeitura);
      return estado.config;
    },
    updateSettings: async (_shopId: string, patch: Record<string, unknown>) => {
      estado.gravacoes.push(patch);
      estado.config = { ...estado.config, ...patch };
      return estado.config;
    },
  },
}));
vi.mock("@tanstack/react-router", () => ({
  Link: ({ to, children, className }: { to: string; children: ReactNode; className?: string }) => (
    <a href={to} className={className}>
      {children}
    </a>
  ),
}));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

const { SinalViaPix } = await import("@/components/pagamentos/sinal-via-pix");

function config(extra: Record<string, unknown> = {}) {
  return {
    shopId: "shop-1",
    stripeStatus: "ACTIVE",
    cardEnabled: true,
    pixEnabled: true,
    payAtVenueEnabled: false,
    policyType: "NONE",
    depositType: null,
    depositValue: null,
    ...extra,
  };
}

function renderizar(contexto: "configurar" | "recebimentos" = "configurar") {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={qc}>
      <SinalViaPix shopId="shop-1" contexto={contexto} />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  estado.config = config();
  estado.falhaLeitura = null;
  estado.gravacoes = [];
});
afterEach(cleanup);

describe("SinalViaPix", () => {
  it("em Recebimentos, a ajuda com reservas falsas aparece até para quem não muda o sinal", async () => {
    estado.falhaLeitura = "forbidden";
    renderizar("recebimentos");
    expect(await screen.findByText("Só o dono da empresa vê e altera o sinal.")).toBeTruthy();
    expect(screen.getByText("Estou recebendo reservas falsas. O que fazer?")).toBeTruthy();
    cleanup();
    renderizar("configurar");
    await screen.findByText("Só o dono da empresa vê e altera o sinal.");
    expect(screen.queryByText(/reservas falsas/)).toBeNull();
  });

  it("desligado: 1 clique liga o sinal de 30% via Pix", async () => {
    renderizar();
    const botao = await screen.findByRole("button", { name: "Cobrar sinal de 30% via Pix" });
    await userEvent.click(botao);
    await waitFor(() =>
      expect(estado.gravacoes).toEqual([
        { policyType: "DEPOSIT", depositType: "PERCENTAGE", depositValue: 30, pixEnabled: true },
      ]),
    );
    expect(await screen.findByText("Ligado: sinal de 30% do serviço.")).toBeTruthy();
  });

  it("ligado: mostra o percentual, troca para 50% e desliga", async () => {
    estado.config = config({ policyType: "DEPOSIT", depositType: "PERCENTAGE", depositValue: 30 });
    renderizar();
    expect(await screen.findByText("Ligado: sinal de 30% do serviço.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "30%" }).getAttribute("aria-pressed")).toBe("true");
    await userEvent.click(screen.getByRole("button", { name: "50%" }));
    await waitFor(() => expect(estado.gravacoes.at(-1)).toMatchObject({ depositValue: 50 }));
    await userEvent.click(await screen.findByRole("button", { name: "Desligar o sinal" }));
    await waitFor(() => expect(estado.gravacoes.at(-1)).toEqual({ policyType: "NONE" }));
    expect(await screen.findByRole("button", { name: "Cobrar sinal de 30% via Pix" })).toBeTruthy();
  });

  it("sinal de valor fixo: nenhum clique acidental troca por percentual", async () => {
    estado.config = config({ policyType: "DEPOSIT", depositType: "FIXED", depositValue: 5000 });
    renderizar();
    expect(await screen.findByText("Ligado: sinal de valor fixo por serviço.")).toBeTruthy();
    // os percentuais só aparecem depois de pedir a troca
    expect(screen.queryByRole("button", { name: "30%" })).toBeNull();
    await userEvent.click(
      screen.getByRole("button", { name: "Trocar o valor fixo por um percentual" }),
    );
    expect(estado.gravacoes).toEqual([]);
    await userEvent.click(screen.getByRole("button", { name: "30%" }));
    await waitFor(() =>
      expect(estado.gravacoes.at(-1)).toMatchObject({
        depositType: "PERCENTAGE",
        depositValue: 30,
      }),
    );
  });

  it("valor total: diz o que está ligado e oferece trocar por sinal", async () => {
    estado.config = config({ policyType: "FULL" });
    renderizar();
    expect(
      await screen.findByText("Hoje você cobra o valor total do serviço no agendamento online."),
    ).toBeTruthy();
    expect(screen.getByRole("button", { name: "Trocar por sinal de 30%" })).toBeTruthy();
  });

  it("conta Stripe inativa: avisa e, no cadastro, leva a conectar", async () => {
    estado.config = config({ stripeStatus: "NOT_CONNECTED" });
    renderizar("configurar");
    expect(
      await screen.findByText("O sinal só é cobrado com a conta de recebimentos (Stripe) ativa."),
    ).toBeTruthy();
    expect(
      screen.getByRole("link", { name: "Conectar a conta de recebimentos" }).getAttribute("href"),
    ).toBe("/admin/configuracoes/recebimentos");
  });

  it("conta Stripe ativa: sem aviso de conta", async () => {
    renderizar();
    await screen.findByRole("button", { name: "Cobrar sinal de 30% via Pix" });
    expect(screen.queryByText(/conta de recebimentos \(Stripe\) ativa/)).toBeNull();
  });

  it("leitura que falha não vira 'desligado': mostra o erro com tentar de novo", async () => {
    estado.falhaLeitura = "HTTP_500";
    renderizar();
    expect(await screen.findByText("Não foi possível carregar o sinal.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Cobrar sinal/ })).toBeNull();
    estado.falhaLeitura = null;
    await userEvent.click(screen.getByRole("button", { name: "Tentar de novo" }));
    expect(await screen.findByRole("button", { name: "Cobrar sinal de 30% via Pix" })).toBeTruthy();
  });

  it("quem não é dono vê o motivo", async () => {
    estado.falhaLeitura = "forbidden";
    renderizar();
    expect(await screen.findByText("Só o dono da empresa vê e altera o sinal.")).toBeTruthy();
  });
});

const PESSOAS = [
  ["barbearia", "cliente"],
  ["clinica", "paciente"],
  ["academia", "aluno"],
] as const;
it.each(PESSOAS)("a ajuda com reservas falsas usa a palavra do ramo (%s)", async (ramo, pessoa) => {
  render(
    <RamosDaTelaProvider value={[ramo]}>
      <QueryClientProvider client={new QueryClient()}>
        <SinalViaPix shopId="shop-1" contexto="recebimentos" />
      </QueryClientProvider>
    </RamosDaTelaProvider>,
  );
  await screen.findByText("Estou recebendo reservas falsas. O que fazer?");
  expect(
    await screen.findByText(new RegExp(`^O ${pessoa} paga uma parte do serviço`)),
  ).toBeTruthy();
  expect(document.body.textContent).toContain(`abra a ficha do ${pessoa} e bloqueie o número`);
  expect(document.body.textContent).toContain(`para não faltar para os seus ${pessoa}s.`);
});
