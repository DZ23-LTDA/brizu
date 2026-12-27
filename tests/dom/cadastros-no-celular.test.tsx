// Cadastros em 390 px. Largura e toque foram medidos no Chromium; aqui fica o que
// impede o conserto de ser desfeito.
import { act, cleanup, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ComponentType } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => (opcoes: Record<string, unknown>) => ({ options: opcoes }),
  Link: ({ children }: { children: React.ReactNode }) => <a href="#">{children}</a>,
}));
vi.mock("@/hooks/use-active-shop", () => ({
  useActiveShop: () => ({ shop: null, loading: true }),
}));
vi.mock("@/hooks/use-contexts", () => ({
  useUserContexts: () => ({ contexts: [], active: null, loading: true }),
  ROLE_LABEL: { owner: "Dono" },
}));
vi.mock("@/hooks/use-auth", () => ({ useAuth: () => ({ user: null, loading: true }) }));
vi.mock("@/integrations/supabase/client", () => ({ supabase: {} }));

import { Switch } from "@/components/ui/switch";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";

const telas = {
  Profissionais: await import("@/routes/_authenticated/admin/profissionais"),
  Acessos: await import("@/routes/_authenticated/admin/acessos"),
  Caixa: await import("@/routes/_authenticated/admin/caixa"),
  Comissões: await import("@/routes/_authenticated/admin/comissoes"),
  Metas: await import("@/routes/_authenticated/admin/metas"),
};

afterEach(cleanup);

describe("com a loja ainda carregando, a tela não diz que está vazia", () => {
  it.each(Object.entries(telas))("%s", async (_nome, modulo) => {
    const Pagina = (modulo.Route as unknown as { options: { component: ComponentType } }).options
      .component;
    const { container } = render(
      <QueryClientProvider client={new QueryClient()}>
        <Pagina />
      </QueryClientProvider>,
    );
    await act(async () => {});

    expect(screen.queryByText(/^Nenhum/)).not.toBeInTheDocument();
    expect(
      container.querySelector(".animate-spin") ?? screen.queryByText("Carregando..."),
    ).toBeInTheDocument();
  });
});

describe("alvo de toque dos controles comuns", () => {
  it("o interruptor de 20 px responde em 44 px", () => {
    render(<Switch aria-label="Ativo" />);

    expect(screen.getByRole("switch")).toHaveClass(
      "any-pointer-coarse:relative",
      "any-pointer-coarse:after:-inset-y-3.5",
    );
  });

  it("as abas crescem para 44 px", () => {
    render(
      <Tabs defaultValue="a">
        <TabsList>
          <TabsTrigger value="a">Abertas</TabsTrigger>
        </TabsList>
      </Tabs>,
    );

    expect(screen.getByRole("tab")).toHaveClass("any-pointer-coarse:min-h-11");
    expect(screen.getByRole("tablist")).toHaveClass("any-pointer-coarse:h-auto");
  });
});
