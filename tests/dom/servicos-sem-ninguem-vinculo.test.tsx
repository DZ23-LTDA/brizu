import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ComponentType, ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Lista de serviços: o serviço ativo e visível que nenhum profissional ativo atende mostra um aviso com TEXTO
 * ("Ninguém atende este serviço…") e a ação de vincular, que passa pela server function
 * syncProfessionalServices (a permissão é conferida no servidor). Gerente vê o aviso sem a ação.
 */
const mocks = vi.hoisted(() => ({
  papel: "owner",
  falhaLeitura: false,
  situacao: null as null | {
    servicos: unknown[];
    profissionais: unknown[];
    vinculos: unknown[];
  },
  sync: vi.fn(),
  toast: { error: vi.fn(), success: vi.fn(), warning: vi.fn() },
}));
const fixos = vi.hoisted(() => ({ loja: { id: "loja-a" } }));

vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => (opcoes: { component: () => ReactNode }) => ({
    options: opcoes,
  }),
  Link: ({ children, to }: { children: ReactNode; to: string }) => <a href={to}>{children}</a>,
}));
vi.mock("@tanstack/react-start", () => ({ useServerFn: (fn: unknown) => fn }));
vi.mock("@/hooks/use-active-shop", () => ({
  useActiveShop: () => ({
    shop: fixos.loja,
    shopId: fixos.loja.id,
    loading: false,
  }),
}));
vi.mock("@/hooks/use-contexts", () => ({
  useUserContexts: () => ({
    contexts: [
      {
        kind: "admin",
        shopId: "loja-a",
        role: mocks.papel,
        key: "admin:loja-a",
      },
    ],
    loading: false,
  }),
}));
vi.mock("sonner", () => ({ toast: mocks.toast }));
vi.mock("@/lib/loja/professionals-core.functions", () => ({
  syncProfessionalServices: (...a: unknown[]) => mocks.sync(...a),
}));
vi.mock("@/lib/loja/inventory-core.functions", () => ({
  listInventoryItems: vi.fn(),
}));
vi.mock("@/lib/financeiro/consumption.functions", () => ({
  listConsumptionTemplates: vi.fn(),
  replaceConsumptionTemplates: vi.fn(),
}));
vi.mock("@/lib/loja/ler-vinculos-de-servicos", () => ({
  lerSituacaoDeVinculos: () =>
    mocks.falhaLeitura ? Promise.reject(new Error("rede")) : Promise.resolve(mocks.situacao),
}));
const linhas = (nomes: Array<[string, string]>) =>
  nomes.map(([id, name]) => ({
    id,
    shop_id: "loja-a",
    name,
    category: null,
    duration_minutes: 30,
    price: 40,
    active: true,
    commission_pct: 0,
    buffer_minutes: 0,
    public_visible: true,
  }));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    rpc: () =>
      Promise.resolve({
        data: linhas([
          ["a", "Corte"],
          ["b", "Barba"],
        ]),
        error: null,
      }),
    from: () => {
      const q: Record<string, unknown> = {};
      for (const m of ["select", "update", "eq"]) q[m] = () => q;
      q.then = (ok: (v: unknown) => unknown) => Promise.resolve({ error: null }).then(ok);
      return q;
    },
  },
}));

const Servicos = (await import("@/routes/_authenticated/admin/servicos")).Route.options
  .component as ComponentType;

const sv = (id: string, name: string) => ({
  id,
  name,
  active: true,
  public_visible: true,
});
const ana = { id: "p1", name: "Ana", active: true };
const beto = { id: "p2", name: "Beto", active: true };

function abrir(cliente = new QueryClient({ defaultOptions: { queries: { retry: false } } })) {
  render(
    <QueryClientProvider client={cliente}>
      <Servicos />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  mocks.papel = "owner";
  mocks.falhaLeitura = false;
  // Corte: sem ninguém. Barba: atendida por Ana, que está ativa.
  mocks.situacao = {
    servicos: [sv("a", "Corte"), sv("b", "Barba")],
    profissionais: [ana, beto],
    vinculos: [{ service_id: "b", professional_id: "p1" }],
  };
  mocks.sync.mockReset().mockResolvedValue({ ok: true });
  Object.values(mocks.toast).forEach((f) => f.mockReset());
});
afterEach(cleanup);

describe("Serviços: serviço sem ninguém para atender", () => {
  it("só o serviço solto ganha o aviso em texto e a ação de vincular", async () => {
    abrir();
    const avisos = await screen.findAllByTestId("servico-sem-ninguem");
    expect(avisos).toHaveLength(1);
    expect(avisos[0]).toHaveTextContent(
      "Ninguém atende este serviço. Ele não aparece no agendamento.",
    );
    expect(
      within(avisos[0]!).getByRole("button", {
        name: "Vincular profissional a Corte",
      }),
    ).toBeInTheDocument();
  });

  it("Vincular: manda ao servidor só a INCLUSÃO deste serviço, sem trocar o conjunto do profissional", async () => {
    abrir();
    fireEvent.click(
      await screen.findByRole("button", {
        name: "Vincular profissional a Corte",
      }),
    );
    // todos os ativos já vêm marcados; desmarca o Beto
    const dialogo = await screen.findByRole("dialog");
    await within(dialogo).findByLabelText("Ana");
    fireEvent.click(within(dialogo).getByLabelText("Beto"));
    fireEvent.click(within(dialogo).getByRole("button", { name: "Vincular" }));
    await waitFor(() => expect(mocks.sync).toHaveBeenCalledTimes(1));
    const chamada = mocks.sync.mock.calls[0]![0] as {
      data: {
        professionalId: string;
        shopId: string;
        serviceIds: string[];
        onlyAdd?: boolean;
      };
    };
    expect(chamada.data.professionalId).toBe("p1");
    expect(chamada.data.shopId).toBe("loja-a");
    // só o Corte, em modo de inclusão: o que outra sessão vinculou à Ana entre a leitura e a gravação fica
    expect(chamada.data.serviceIds).toEqual(["a"]);
    expect(chamada.data.onlyAdd).toBe(true);
    await waitFor(() => expect(mocks.toast.success).toHaveBeenCalled());
  });

  it("desativar um serviço refaz o aviso na hora (sem esperar o ciclo de 1 minuto)", async () => {
    const cliente = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const invalidar = vi.spyOn(cliente, "invalidateQueries");
    abrir(cliente);
    fireEvent.click(await screen.findByRole("button", { name: "Desativar Corte" }));
    // a pergunta do ConfirmarAcao (no lugar do confirm() do navegador)
    fireEvent.click(
      within(await screen.findByRole("alertdialog")).getByRole("button", {
        name: "Desativar serviço",
      }),
    );
    await waitFor(() => {
      const chaves = invalidar.mock.calls.map((c) => JSON.stringify(c[0]?.queryKey));
      expect(chaves).toContain(JSON.stringify(["servicos-sem-profissional", "loja-a"]));
    });
  });

  it("o diálogo diz que os ativos já vêm marcados", async () => {
    abrir();
    fireEvent.click(
      await screen.findByRole("button", {
        name: "Vincular profissional a Corte",
      }),
    );
    const dialogo = await screen.findByRole("dialog");
    await within(dialogo).findByLabelText("Ana");
    expect(dialogo).toHaveTextContent("já vêm marcados");
  });

  it("servidor recusa (sem permissão): erro na tela, o diálogo continua aberto", async () => {
    mocks.sync.mockRejectedValue(new Error("forbidden"));
    abrir();
    fireEvent.click(
      await screen.findByRole("button", {
        name: "Vincular profissional a Corte",
      }),
    );
    const dialogo = await screen.findByRole("dialog");
    await within(dialogo).findByLabelText("Ana");
    fireEvent.click(within(dialogo).getByRole("button", { name: "Vincular" }));
    await waitFor(() => expect(mocks.toast.error).toHaveBeenCalled());
    expect(screen.getByRole("dialog")).toBeInTheDocument();
  });

  it("gerente: vê o aviso, sem o botão, e é mandado a quem administra", async () => {
    mocks.papel = "manager";
    abrir();
    const aviso = await screen.findByTestId("servico-sem-ninguem");
    expect(aviso).toHaveTextContent("Ninguém atende este serviço.");
    expect(within(aviso).queryByRole("button")).toBeNull();
    expect(aviso).toHaveTextContent("Peça a quem administra o estabelecimento para vincular.");
  });

  it("leitura dos vínculos falha: aviso de erro, nunca 'tudo certo'", async () => {
    mocks.falhaLeitura = true;
    abrir();
    expect(
      await screen.findByText(
        "Não foi possível conferir quais serviços estão sem ninguém para atender.",
      ),
    ).toBeInTheDocument();
    expect(screen.queryByTestId("servico-sem-ninguem")).toBeNull();
  });

  it("todos atendidos: nenhum aviso", async () => {
    mocks.situacao = {
      servicos: [sv("a", "Corte"), sv("b", "Barba")],
      profissionais: [ana],
      vinculos: [
        { service_id: "a", professional_id: "p1" },
        { service_id: "b", professional_id: "p1" },
      ],
    };
    abrir();
    await screen.findByText("Corte");
    await new Promise((r) => setTimeout(r, 30));
    expect(screen.queryByTestId("servico-sem-ninguem")).toBeNull();
  });
});
