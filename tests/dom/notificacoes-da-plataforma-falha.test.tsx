/** Se o feed de notificações falha, a página não pode ficar em branco: ela esconderia também a aba Rotinas. */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const feed = vi.hoisted(() => vi.fn());
vi.mock("@tanstack/react-start", () => ({ useServerFn: (fn: unknown) => fn }));
vi.mock("@/lib/plataforma/platform-centers.functions", () => ({
  platformNotificationFeed: () => feed(),
  platformResolveNotification: vi.fn(),
  platformRotinas: () => Promise.resolve([]),
}));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    channel: () => ({ on: () => ({ subscribe: () => ({}) }) }),
    removeChannel: vi.fn(),
  },
}));

import { Route } from "@/routes/_authenticated/platform.notifications";

afterEach(cleanup);

const mostrar = () => {
  const Pagina = Route.options.component as () => React.ReactNode;
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <Pagina />
    </QueryClientProvider>,
  );
};

describe("notificações da plataforma", () => {
  it("o link do e-mail abre direto a aba Rotinas", async () => {
    feed.mockResolvedValue({
      stored: [],
      webhook_failures: [],
      whatsapp_offline: [],
      trials_ending: [],
    });
    window.location.hash = "#rotinas";
    mostrar();
    expect(await screen.findByRole("tab", { name: "Rotinas", selected: true })).toBeInTheDocument();
    window.location.hash = "";
  });

  it("falha na leitura mostra o erro, o botão de tentar e a aba Rotinas", async () => {
    feed.mockRejectedValue(new Error("falhou"));
    mostrar();
    expect(await screen.findByText("Não foi possível ler as notificações.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /tentar/i })).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "Rotinas" })).toBeInTheDocument();
  });
});
