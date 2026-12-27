// Nome acessível de barras de progresso e campos de formulário que o axe apontou sem nome:
// as barras de /app/pacotes e /app/fidelidade e os campos de /professional/perfil.
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen } from "@testing-library/react";
import type { ComponentType, ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  pacotes: [] as unknown[],
}));

vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => (opcoes: unknown) => ({ options: opcoes }),
  useSearch: () => ({}),
  Link: ({ children }: { children: ReactNode }) => <a>{children}</a>,
}));
vi.mock("@tanstack/react-start", () => ({
  // cada função do servidor vira a própria função de teste
  useServerFn: (fn: () => Promise<unknown>) => fn,
}));
vi.mock("@/lib/financeiro/packages.functions", () => ({
  listMyPackages: () => Promise.resolve(mocks.pacotes),
}));
vi.mock("@/lib/google/google-calendar.functions", () => ({
  getMyCalendarStatus: () => Promise.resolve({ connected: false }),
  disconnectMyCalendar: () => Promise.resolve({}),
  getGoogleAuthUrl: () => Promise.resolve({ url: "" }),
}));
vi.mock("@/hooks/use-auth", () => ({ useAuth: () => ({ user: { id: "u-1" } }) }));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    from: () => {
      const consulta: Record<string, unknown> = {
        select: () => consulta,
        eq: () => consulta,
        maybeSingle: () =>
          Promise.resolve({ data: { full_name: "Ana Paula", phone: "11999990000" }, error: null }),
      };
      return consulta;
    },
  },
}));
vi.mock("@/components/conta/cartao-baixar-meus-dados", () => ({
  CartaoBaixarMeusDados: () => null,
}));
vi.mock("@/components/conta/cartao-excluir-conta", () => ({ CartaoExcluirConta: () => null }));
vi.mock("@/components/conta/cartao-passkeys", () => ({ CartaoPasskeys: () => null }));
vi.mock("@/components/conta/cartao-segundo-fator", () => ({ CartaoSegundoFator: () => null }));
vi.mock("@/components/perfil/foto-de-perfil", () => ({ FotoDePerfil: () => null }));

const pacotes = await import("@/routes/_authenticated/app/pacotes");
const perfil = await import("@/routes/_authenticated/professional.perfil");
const pagina = (modulo: { Route: unknown }) =>
  (modulo.Route as { options: { component: ComponentType } }).options.component;

afterEach(cleanup);

describe("/app/pacotes", () => {
  it("cada barra de progresso diz de qual pacote é", async () => {
    mocks.pacotes = [
      {
        id: "p-1",
        status: "active",
        total_sessoes: 10,
        sessoes_usadas: 4,
        comprado_em: "2099-01-01T12:00:00Z",
        vence_em: null,
        pacote: "Pacote de barba",
        descricao: null,
        servicos: [],
        loja: "Studio Bela Forma",
        loja_slug: "bela",
      },
      {
        id: "p-2",
        status: "active",
        total_sessoes: 5,
        sessoes_usadas: 1,
        comprado_em: "2099-01-01T12:00:00Z",
        vence_em: null,
        pacote: "Pacote de corte",
        descricao: null,
        servicos: [],
        loja: "Studio Bela Forma",
        loja_slug: "bela",
      },
    ];
    const Pagina = pagina(pacotes);
    render(<Pagina />);

    expect(
      await screen.findByRole("progressbar", { name: "Sessões usadas do pacote Pacote de barba" }),
    ).toBeTruthy();
    expect(
      screen.getByRole("progressbar", { name: "Sessões usadas do pacote Pacote de corte" }),
    ).toBeTruthy();
  });
});

describe("/professional/perfil", () => {
  it("cada campo se acha pelo rótulo visível", async () => {
    const Pagina = pagina(perfil);
    render(
      <QueryClientProvider client={new QueryClient()}>
        <Pagina />
      </QueryClientProvider>,
    );

    const nome = await screen.findByLabelText("Nome completo");
    const telefone = screen.getByLabelText("Telefone");
    expect(nome).toHaveValue("Ana Paula");
    expect(telefone).toHaveValue("11999990000");
    // o teclado do celular certo e o preenchimento automático do navegador
    expect(telefone).toHaveAttribute("type", "tel");
    expect(telefone).toHaveAttribute("autocomplete", "tel");
    expect(nome).toHaveAttribute("autocomplete", "name");
    // dois campos, dois ids: o rótulo de um não pode abrir o outro
    expect(nome.id).not.toBe("");
    expect(nome.id).not.toBe(telefone.id);
  });
});
