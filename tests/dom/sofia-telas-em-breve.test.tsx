import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ComponentType } from "react";

/**
 * I1/F2: dona, administrador e gerente que abrirem as telas internas da Sofia pela
 * URL veem "Em breve", e nada da conversa nem do impacto é montado.
 */
vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => (opcoes: object) => ({
    options: opcoes,
    useParams: () => ({ threadId: "qualquer" }),
  }),
}));
vi.mock("@/integrations/supabase/client", () => ({ supabase: {} }));
vi.mock("@/hooks/use-active-shop", () => ({ useActiveShop: () => ({ shop: null }) }));
vi.mock("@/hooks/use-contexts", () => ({ useUserContexts: () => ({ contexts: [] }) }));
vi.mock("@/lib/sofia/sofia-threads.functions", () => ({ getSofiaThreadMessages: vi.fn() }));
vi.mock("@/components/sofia/SofiaImpactDashboard", () => ({
  SofiaImpactDashboard: () => <div>PAINEL DE IMPACTO</div>,
}));
vi.mock("@/components/sofia/SofiaAutoReplyToggle", () => ({
  SofiaAutoReplyToggle: () => <div>CHAVE DA RESPOSTA</div>,
}));
vi.mock("@ai-sdk/react", () => ({ useChat: () => ({ messages: [], sendMessage: vi.fn() }) }));
vi.mock("@tanstack/react-start", async (original) => ({
  ...(await original<typeof import("@tanstack/react-start")>()),
  useServerFn: <T,>(fn: T) => fn,
}));

afterEach(cleanup);

async function pagina(caminho: string): Promise<ComponentType> {
  const m = (await import(caminho)) as { Route: { options: { component: ComponentType } } };
  return m.Route.options.component;
}

describe("telas internas da Sofia no painel", () => {
  it.each([
    ["impacto", "@/routes/_authenticated/admin/sofia-impacto"],
    ["conversa", "@/routes/_authenticated/admin/sofia.$threadId"],
  ])("%s: mostra 'Em breve' e não monta a tela de verdade", async (_nome, caminho) => {
    const Pagina = await pagina(caminho);
    render(<Pagina />);
    expect(
      screen.getByRole("heading", { name: /Sofia no WhatsApp: em breve/ }),
    ).toBeInTheDocument();
    expect(screen.queryByText("PAINEL DE IMPACTO")).toBeNull();
    expect(screen.queryByText("CHAVE DA RESPOSTA")).toBeNull();
    expect(screen.queryByRole("textbox")).toBeNull();
  });
});
