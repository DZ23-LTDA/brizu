import { render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

// Modo de leitura no topo do painel: quem escolhe plano vê o botão; a recepção vê o pedido à dona.

vi.mock("@tanstack/react-router", () => ({
  Link: ({ to, children, ...rest }: { to: string; children: React.ReactNode }) => (
    <a href={to} {...rest}>
      {children}
    </a>
  ),
}));
vi.mock("@/lib/financeiro/entitlements", () => ({
  fetchEntitlements: vi.fn(async () => ({ state: { access: "RESTRICTED", trialEndsAt: null } })),
  accessMessage: vi.fn(() => ({
    title: "Sua conta está em modo de leitura",
    detail: "Escolha um plano para voltar a alterar.",
  })),
}));
vi.mock("@/lib/infra/logger", () => ({ logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn() } }));

const { TrialBanner } = await import("@/components/trial-banner");

describe("aviso de modo de leitura no painel", () => {
  it("dona e gerência veem 'Escolher um plano' com o link de planos", async () => {
    render(<TrialBanner shopId="loja-a" podeEscolherPlano />);
    const link = await screen.findByRole("link", { name: /Escolher um plano/ });
    expect(link.getAttribute("href")).toBe("/planos");
  });

  it("recepção não vê o botão de planos e lê o pedido à dona", async () => {
    render(<TrialBanner shopId="loja-a" podeEscolherPlano={false} />);
    expect(await screen.findByText("Peça à dona da loja para escolher um plano.")).toBeTruthy();
    expect(screen.queryByRole("link", { name: /plano/i })).toBeNull();
  });

  it("sem informar o papel, o padrão é não mostrar o botão de planos", async () => {
    render(<TrialBanner shopId="loja-a" />);
    await waitFor(() =>
      expect(screen.getByText("Peça à dona da loja para escolher um plano.")).toBeTruthy(),
    );
    expect(screen.queryByRole("link", { name: /plano/i })).toBeNull();
  });

  it("aviso não severo (trial acabando): recepção não vê 'Ver planos', lê o pedido à dona", async () => {
    const { fetchEntitlements } = await import("@/lib/financeiro/entitlements");
    vi.mocked(fetchEntitlements).mockResolvedValueOnce({
      state: { access: "TRIAL", trialEndsAt: new Date(Date.now() + 2 * 86_400_000).toISOString() },
    } as never);
    render(<TrialBanner shopId="loja-b" podeEscolherPlano={false} />);
    expect(await screen.findByText("Peça à dona da loja para ver os planos.")).toBeTruthy();
    expect(screen.queryByRole("link", { name: /Ver planos/ })).toBeNull();
  });

  it("aviso não severo: dona e gerência continuam com 'Ver planos'", async () => {
    const { fetchEntitlements } = await import("@/lib/financeiro/entitlements");
    vi.mocked(fetchEntitlements).mockResolvedValueOnce({
      state: { access: "TRIAL", trialEndsAt: new Date(Date.now() + 2 * 86_400_000).toISOString() },
    } as never);
    render(<TrialBanner shopId="loja-c" podeEscolherPlano />);
    const link = await screen.findByRole("link", { name: /Ver planos/ });
    expect(link.getAttribute("href")).toBe("/planos");
  });
});
