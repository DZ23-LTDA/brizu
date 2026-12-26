import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ComponentType, ReactNode } from "react";

/**
 * I1/F2: na Central de Integrações o cartão da Sofia não mostra o status real da IA
 * nem link para a tela fechada: diz "Em breve", mesmo com a IA conectada no banco.
 */
vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => (opcoes: object) => ({ options: opcoes }),
  Link: ({ children, to }: { children: ReactNode; to: string }) => <a href={to}>{children}</a>,
}));
vi.mock("@/hooks/use-active-shop", () => ({
  useActiveShop: () => ({
    shop: { id: "loja-1", timezone: "America/Sao_Paulo" },
    loading: false,
    error: null,
  }),
}));
// A função de servidor e o react-start vão inteiros no mock, sem o original: só
// importá-los custava de 6 a 9 s no contêiner carregado (o zod, então transformado
// por inteiro pelo vitest, mais o middleware de sessão), e o teste estourava os 15 s.
// O catálogo vem de verdade, do módulo puro integration-hub-catalog.
vi.mock("@/lib/plataforma/integration-hub.functions", () => ({
  listProviders: async () => [
    { kind: "ai", provider: "openai", enabled: true, last_status: "ok", last_checked_at: null },
  ],
}));
vi.mock("@/lib/clientes/google-contatos-situacao.functions", () => ({
  lerSituacaoDosContatos: async () => ({ ok: true, situacao: "nao_conectado" }),
}));
vi.mock("@tanstack/react-start", () => ({
  useServerFn: <T,>(fn: T) => fn,
}));

afterEach(cleanup);

// A tela é carregada UMA vez, aqui no topo (depois dos vi.mock): o import frio da rota é lento e, dentro do
// primeiro `it`, comia o prazo de 15 s do teste com a suíte inteira em paralelo. Aqui é preparação do arquivo.
const m = (await import("@/routes/_authenticated/admin/configuracoes/integracoes")) as {
  Route: { options: { component: ComponentType } };
};
const Pagina = m.Route.options.component;

describe("Central de Integrações: cartão da Sofia", () => {
  it("mostra 'Em breve', sem status de conectada e sem link para a tela fechada", async () => {
    const cliente = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={cliente}>
        <Pagina />
      </QueryClientProvider>,
    );
    const titulo = await screen.findByText("Sofia IA");
    const cartao = titulo.closest("[class*='border-gold']") as HTMLElement;
    // a consulta terminou: o cartão da Sofia saiu de "Verificando"
    await waitFor(() => expect(within(cartao).queryByText("Verificando")).toBeNull(), {
      timeout: 8000,
    });
    expect(within(cartao).getByText("Em breve")).toBeInTheDocument();
    expect(within(cartao).queryByText(/Conectad/i)).toBeNull();
    expect(cartao.querySelector("a[href='/admin/sofia-impacto']")).toBeNull();
  });
});
