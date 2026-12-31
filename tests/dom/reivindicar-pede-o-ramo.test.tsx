import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ComponentType } from "react";
import { describe, expect, it, vi } from "vitest";
import { ThemeProviderContext } from "@/components/theme-context";

/* O pedido leva o ramo de quem pede (20261124003632): a aprovação não chuta ramo. */
const pedir = vi.hoisted(() => vi.fn());
vi.mock("@tanstack/react-router", async (orig) => ({
  ...(await orig<typeof import("@tanstack/react-router")>()),
  createFileRoute: () => (opcoes: Record<string, unknown>) => ({
    options: opcoes,
    useLoaderData: () => ({
      slug: "exemplo",
      name: "Barbearia Exemplo",
      claim_state: "UNCLAIMED",
      pre_registration_id: "00000000-0000-4000-8000-000000000001",
      published: false,
    }),
  }),
  useNavigate: () => () => {},
}));
vi.mock("@tanstack/react-start", () => ({ useServerFn: (fn: unknown) => fn }));
vi.mock("@/hooks/use-auth", () => ({
  useAuth: () => ({ user: { email: "pessoa@exemplo.invalid" }, loading: false }),
}));
vi.mock("@/lib/loja/barber-catalog.server", () => ({
  getBarberClaimProfile: vi.fn(),
  requestBarberProfileClaim: pedir,
}));

const { Route } = await import("@/routes/reivindicar.$slug");

describe("/reivindicar/<slug> pede o ramo", () => {
  it("sem ramo não envia; com ramo, o pedido leva a escolha", async () => {
    pedir.mockResolvedValue({ ok: true });
    const Tela = (Route as unknown as { options: { component: ComponentType } }).options.component;
    render(
      <ThemeProviderContext.Provider
        value={{ theme: "light", resolvedTheme: "light", setTheme: () => {} }}
      >
        <Tela />
      </ThemeProviderContext.Provider>,
    );
    fireEvent.click(screen.getByRole("button", { name: "Enviar solicitação" }));
    expect(screen.getByRole("alert").textContent).toMatch(/Marque ao menos um ramo/);
    expect(pedir).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("checkbox", { name: /Barbearia/i }));
    fireEvent.click(screen.getByRole("button", { name: "Enviar solicitação" }));
    await waitFor(() => expect(pedir).toHaveBeenCalled());
    expect(pedir.mock.calls[0][0].data.ramos).toEqual(["barbearia"]);
    expect(await screen.findByText("Solicitação recebida")).toBeTruthy();
  }, 120_000);
});
