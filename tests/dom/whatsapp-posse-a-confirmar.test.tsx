/**
 * B2 (20261124003122): o painel do WhatsApp avisa quando o número da Meta está salvo sem a posse
 * provada (as mensagens não entram até a dona salvar de novo), e diz a quem não é dona o que fazer.
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen } from "@testing-library/react";
import type { ComponentType, ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

const LOJA = "3a674076-695b-4c1c-8350-96920ad25824";
const g = vi.hoisted(() => ({
  status: vi.fn(),
  papel: "owner" as string,
}));

vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => (opcoes: unknown) => ({ options: opcoes }),
  Link: ({ children }: { children: ReactNode }) => <a href="/">{children}</a>,
}));
vi.mock("@tanstack/react-start", () => ({ useServerFn: (fn: unknown) => fn }));
vi.mock("@/lib/atendimento/whatsapp-hub.functions", () => ({
  getWhatsAppStatus: (...a: unknown[]) => g.status(...a),
  switchWhatsAppProvider: vi.fn(),
  updateMetaCredentials: vi.fn(),
}));
vi.mock("@/hooks/use-contexts", () => ({
  useUserContexts: () => ({ contexts: [{ kind: "admin", shopId: LOJA, role: g.papel }] }),
}));
vi.mock("@/hooks/use-active-shop", () => ({
  useActiveShop: () => ({ shop: { id: LOJA }, loading: false }),
}));
vi.mock("@/components/admin/EvolutionConnector", () => ({ EvolutionConnector: () => null }));
vi.mock("@/components/admin/MetaOficialConnector", () => ({ MetaOficialConnector: () => null }));
vi.mock("sonner", () => ({ toast: { error: vi.fn(), success: vi.fn() } }));

import { Route } from "../../src/routes/_authenticated/admin/whatsapp";

const Painel = (Route as unknown as { options: { component: ComponentType } }).options.component;

function abrir(
  posseProvadaEm: string | null,
  phoneNumberId = "123456789",
  avisoDaConexao: string | null = null,
) {
  g.status.mockResolvedValue({
    status: "connected",
    activeProvider: "meta",
    instanceName: null,
    providers: [
      {
        provider: "cloud_api",
        kind: "whatsapp",
        enabled: true,
        config: { phone_number_id: phoneNumberId, waba_id: "998877" },
        posseProvadaEm,
        avisoDaConexao,
      },
    ],
  });
  const cliente = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={cliente}>
      <Painel />
    </QueryClientProvider>,
  );
}

afterEach(() => {
  cleanup();
  g.papel = "owner";
});

describe("painel do WhatsApp: posse do número da Meta", () => {
  it("número sem posse provada: a dona vê o aviso e o que fazer", async () => {
    abrir(null);
    expect(await screen.findByText("Confirme que este número é da sua empresa")).toBeTruthy();
    const aviso = screen.getByRole("alert");
    expect(aviso.textContent).toContain("não entram no atendimento");
    expect(aviso.textContent).toContain("“Salvar Credenciais” de novo");
  });

  it("o testar derrubou a posse: a dona vê que o número deixou de ser reconhecido e o que fazer", async () => {
    const { TEXTO_POSSE_DEIXOU_DE_CONFERIR } =
      await import("@/lib/atendimento/posse-do-numero-meta.server");
    abrir(null, "123456789", TEXTO_POSSE_DEIXOU_DE_CONFERIR);
    expect(await screen.findByText("Confirme que este número é da sua empresa")).toBeTruthy();
    const aviso = screen.getByRole("alert");
    expect(aviso.textContent).toContain("deixou de reconhecer este número");
    expect(aviso.textContent).toContain("fale com o suporte");
  });

  it("quem não é dona vê o aviso e é mandado à dona", async () => {
    g.papel = "manager";
    abrir(null);
    await screen.findByText("Confirme que este número é da sua empresa");
    expect(screen.getByRole("alert").textContent).toContain("Peça à dona da empresa");
  });

  it("posse provada: sem aviso", async () => {
    abrir("2026-12-23T00:00:00Z");
    await screen.findByText("Configuração Meta Cloud API");
    expect(screen.queryByText("Confirme que este número é da sua empresa")).toBeNull();
  });

  it("sem número salvo: sem aviso", async () => {
    abrir(null, "");
    await screen.findByText("Configuração Meta Cloud API");
    expect(screen.queryByText("Confirme que este número é da sua empresa")).toBeNull();
  });
});
