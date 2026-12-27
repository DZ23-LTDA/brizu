// Lembretes: a recepção lê e não edita; a gestão edita (decisão de 02/12;
// RLS da migração 20261124002710). Sem o papel ainda carregado, a tela não
// oferece botão de edição que o banco recusaria.
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  // objeto fixo: um { id } novo a cada render recarregaria a lista sem parar
  ativa: { shop: { id: "loja-a" }, loading: false },
  contexts: [] as Array<{ kind: string; role?: string; shopId?: string }>,
}));

vi.mock("@tanstack/react-router", () => ({ createFileRoute: () => (o: object) => o }));
vi.mock("@/hooks/use-active-shop", () => ({
  useActiveShop: () => mocks.ativa,
}));
vi.mock("@/hooks/use-contexts", () => ({
  useUserContexts: () => ({ contexts: mocks.contexts, active: null, loading: false }),
}));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    from: () => {
      const consulta = {
        select: () => consulta,
        eq: () => consulta,
        ilike: () => consulta,
        order: () => consulta,
        range: () => consulta,
        then: (ok: (r: unknown) => unknown) =>
          Promise.resolve({
            data: [
              {
                id: "l1",
                shop_id: "loja-a",
                name: "Véspera",
                channel: "whatsapp",
                offset_minutes: 1440,
                active: true,
              },
            ],
            error: null,
            count: 1,
          }).then(ok),
      };
      return consulta;
    },
  },
}));

const { Route } = await import("@/routes/_authenticated/admin/lembretes");
const Pagina = (Route as unknown as { component: () => React.JSX.Element }).component;

afterEach(cleanup);

async function abrir(papel?: string) {
  mocks.contexts = papel ? [{ kind: "admin", role: papel, shopId: "loja-a" }] : [];
  render(<Pagina />);
  await act(async () => {});
  expect(await screen.findByText("Véspera")).toBeInTheDocument();
}

describe("Lembretes por papel", () => {
  it("a recepção vê os lembretes, sem Novo nem ações, e sabe por quê", async () => {
    await abrir("reception");
    expect(screen.queryByRole("button", { name: /Novo/ })).not.toBeInTheDocument();
    expect(screen.queryByRole("columnheader", { name: /Ações/ })).not.toBeInTheDocument();
    expect(
      screen.getByText(/Só a gestão do estabelecimento cria e altera os lembretes/),
    ).toBeInTheDocument();
  });

  it("a gerente vê os lembretes e pode criar", async () => {
    await abrir("manager");
    expect(screen.getByRole("button", { name: /Novo/ })).toBeInTheDocument();
    expect(screen.queryByText(/Só a gestão do estabelecimento/)).not.toBeInTheDocument();
  });

  it("um papel fora da gestão (ex.: profissional) também não edita", async () => {
    await abrir("professional");
    expect(screen.queryByRole("button", { name: /Novo/ })).not.toBeInTheDocument();
    expect(
      screen.getByText(/Só a gestão do estabelecimento cria e altera os lembretes/),
    ).toBeInTheDocument();
  });

  it("a dona edita", async () => {
    await abrir("owner");
    expect(screen.getByRole("button", { name: /Novo/ })).toBeInTheDocument();
  });

  it("sem o papel carregado, nada de botão de edição", async () => {
    await abrir();
    expect(screen.queryByRole("button", { name: /Novo/ })).not.toBeInTheDocument();
  });
});
