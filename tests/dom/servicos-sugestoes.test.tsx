import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ComponentType, ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/** Tela de Serviços vazia: a sugestão do ramo só preenche o formulário; o preço é da dona. */
const mocks = vi.hoisted(() => ({
  papel: "owner",
  loja: { id: "loja-a", ramos: ["nails"] as string[] | null },
  inserir: vi.fn(),
}));

vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => (opcoes: { component: () => ReactNode }) => ({ options: opcoes }),
  Link: ({ children, to }: { children: ReactNode; to: string }) => <a href={to}>{children}</a>,
}));
vi.mock("@tanstack/react-start", () => ({ useServerFn: (fn: unknown) => fn }));
vi.mock("@/hooks/use-active-shop", () => ({
  useActiveShop: () => ({ shop: mocks.loja, shopId: mocks.loja.id, loading: false }),
}));
vi.mock("@/hooks/use-contexts", () => ({
  useUserContexts: () => ({
    contexts: [{ kind: "admin", shopId: "loja-a", role: mocks.papel, key: "admin:loja-a" }],
    loading: false,
  }),
}));
vi.mock("sonner", () => ({ toast: { error: vi.fn(), success: vi.fn(), warning: vi.fn() } }));
vi.mock("@/lib/loja/professionals-core.functions", () => ({ syncProfessionalServices: vi.fn() }));
vi.mock("@/lib/loja/inventory-core.functions", () => ({ listInventoryItems: vi.fn() }));
vi.mock("@/lib/financeiro/consumption.functions", () => ({
  listConsumptionTemplates: vi.fn(),
  replaceConsumptionTemplates: vi.fn(),
}));
vi.mock("@/lib/loja/ler-vinculos-de-servicos", () => ({
  lerSituacaoDeVinculos: () => Promise.resolve({ servicos: [], profissionais: [], vinculos: [] }),
}));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    rpc: () => Promise.resolve({ data: [], error: null }),
    from: (tabela: string) => {
      const q: Record<string, unknown> = {};
      for (const m of ["select", "eq"]) q[m] = () => q;
      q.insert = (linha: unknown) => {
        mocks.inserir(tabela, linha);
        return q;
      };
      q.maybeSingle = () => Promise.resolve({ data: { id: "novo" }, error: null });
      q.then = (ok: (v: unknown) => unknown) => Promise.resolve({ data: [], error: null }).then(ok);
      return q;
    },
  },
}));

const Servicos = (await import("@/routes/_authenticated/admin/servicos")).Route.options
  .component as ComponentType;

async function abrir() {
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <Servicos />
    </QueryClientProvider>,
  );
  await screen.findByText("Nenhum serviço cadastrado ainda.");
}
const valor = (rotulo: string) => (screen.getByLabelText(rotulo) as HTMLInputElement).value;
const salvar = () =>
  act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Salvar" }));
  });

beforeEach(() => {
  mocks.papel = "owner";
  mocks.loja = { id: "loja-a", ramos: ["nails"] };
  mocks.inserir.mockReset();
});
afterEach(cleanup);

describe("Serviços: sugestões na lista vazia", () => {
  it("a sugestão preenche nome e duração, sem preço, e nada é gravado antes de Salvar", async () => {
    await abrir();
    fireEvent.click(screen.getByRole("button", { name: "Manicure · 45 min" }));
    expect([valor("Nome"), valor("Duração (min)"), valor("Preço (R$)")]).toEqual([
      "Manicure",
      "45",
      "",
    ]);
    expect(mocks.inserir).not.toHaveBeenCalled();

    // sem preço não vira serviço grátis em silêncio
    await salvar();
    const aviso = await screen.findByText("Informe o preço (use 0 se o serviço for gratuito).");
    expect(screen.getByLabelText("Preço (R$)").getAttribute("aria-describedby")).toBe(aviso.id);
    expect(mocks.inserir).not.toHaveBeenCalled();

    fireEvent.change(screen.getByLabelText("Preço (R$)"), { target: { value: "35" } });
    await salvar();
    await waitFor(() =>
      expect(mocks.inserir).toHaveBeenCalledWith(
        "services",
        expect.objectContaining({
          shop_id: "loja-a",
          name: "Manicure",
          duration_minutes: 45,
          price: 35,
          // vazio usa o percentual do profissional; antes o campo nascia em 0 e ninguém recebia
          commission_pct: null,
        }),
      ),
    );
  });

  it("sair de A combinar pede o preço de novo, em vez de salvar de graça", async () => {
    await abrir();
    fireEvent.click(screen.getByRole("button", { name: "Manicure · 45 min" }));
    const tipo = screen.getByLabelText("Como o preço aparece");
    fireEvent.change(tipo, { target: { value: "a_combinar" } });
    await waitFor(() => expect(screen.queryByLabelText("Preço (R$)")).toBeNull());
    fireEvent.change(tipo, { target: { value: "fixo" } });
    await waitFor(() => expect(valor("Preço (R$)")).toBe(""));
    await salvar();
    await screen.findByText("Informe o preço (use 0 se o serviço for gratuito).");
    expect(mocks.inserir).not.toHaveBeenCalled();

    // "A combinar" continua salvando sem pedir preço
    fireEvent.change(tipo, { target: { value: "a_combinar" } });
    await waitFor(() => expect(screen.queryByLabelText("Preço (R$)")).toBeNull());
    await salvar();
    await waitFor(() =>
      expect(mocks.inserir).toHaveBeenCalledWith(
        "services",
        expect.objectContaining({ price: 0, preco_tipo: "a_combinar" }),
      ),
    );
  });

  it("fechar e abrir em Novo não traz a sugestão de antes", async () => {
    await abrir();
    fireEvent.click(screen.getByRole("button", { name: "Manicure · 45 min" }));
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    fireEvent.click(screen.getByRole("button", { name: "Novo" }));
    expect(valor("Nome")).toBe("");
  });

  it("quem não pode cadastrar vê só que não há serviço", async () => {
    mocks.papel = "manager";
    await abrir();
    expect(screen.queryByText(/Toque em uma sugestão/)).toBeNull();
    expect(screen.queryByRole("button", { name: /min$/ })).toBeNull();
  });

  it("sem ramo não há sugestão nem convite para tocar em uma", async () => {
    mocks.loja = { id: "loja-a", ramos: null };
    await abrir();
    expect(screen.queryByText(/Toque em uma sugestão/)).toBeNull();
    expect(screen.getByRole("button", { name: "Novo" })).toBeTruthy();
  });
});
