// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

// Fidelidade em loja com mais contas do que a lista mostra: antes, do 201º em
// diante (por pontos) o cliente não aparecia nem podia resgatar.

const mocks = vi.hoisted(() => ({
  componente: null as null | (() => ReactNode),
  redeem: vi.fn(),
  contas: [] as Array<Record<string, unknown>>,
  filtros: [] as Array<[string, string, string]>,
  falhar: false,
  loja: "shop-a",
}));

vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => (opcoes: { component: () => ReactNode }) => {
    mocks.componente = opcoes.component;
    return opcoes;
  },
}));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock("@/hooks/use-active-shop", () => ({
  useActiveShop: () => ({ shop: { id: mocks.loja }, loading: false }),
}));
vi.mock("@/lib/clientes/loyalty.functions", () => ({
  redeemReward: "redeemReward",
  listRedemptions: "listRedemptions",
  createLoyaltyReward: "createLoyaltyReward",
  setRewardMinTier: "setRewardMinTier",
}));
vi.mock("@tanstack/react-start", () => ({
  useServerFn: (nome: string) =>
    nome === "redeemReward"
      ? mocks.redeem
      : nome === "listRedemptions"
        ? () => Promise.resolve([])
        : vi.fn(),
}));
vi.mock("@/components/ui/select", () => {
  const Passa = ({ children }: { children?: ReactNode }) => <>{children}</>;
  return {
    Select: ({
      children,
      onValueChange,
    }: {
      children: ReactNode;
      onValueChange?: (v: string) => void;
    }) => (
      <div>
        <button type="button" onClick={() => onValueChange?.("rw-prod")}>
          escolher recompensa
        </button>
        {children}
      </div>
    ),
    SelectItem: () => null,
    SelectContent: Passa,
    SelectTrigger: Passa,
    SelectValue: () => null,
  };
});
// 3661: as contas de fidelidade (com o contato) vêm por brizu_contas_de_fidelidade (o servidor
// filtra por nome ou telefone, ordena por pontos e devolve até _quantas+1); loyalty_rewards segue direto
const semAcento = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    rpc: (nome: string, args: unknown) => {
      if (nome !== "brizu_contas_de_fidelidade")
        return Promise.resolve({ data: null, error: null });
      if (mocks.falhar) return Promise.resolve({ data: null, error: { message: "caiu" } });
      const a = (args ?? {}) as { _busca?: string | null; _quantas?: number | null };
      // 3661: mesma régua do servidor — least(greatest(coalesce(_quantas,20),1),50); devolve
      // _quantas+1 para a tela saber que há mais. O teto de 50 é REAL (não só provado no SQL):
      // a tela tem de pedir <=50, senão o aviso "há mais" nunca dispara (vide CONTAS_NA_LISTA).
      const quantas = Math.min(Math.max(a._quantas ?? 20, 1), 50);
      const termo = (a._busca ?? "").trim();
      let linhas = mocks.contas;
      if (termo) {
        const fone = /^[0-9\s()+.-]+$/.test(termo) && /[0-9].*[0-9]/.test(termo);
        const campo = (c: Record<string, unknown>, k: "name" | "phone") =>
          String((c.clients as Record<string, string>)[k] ?? "");
        if (fone) {
          const digitos = termo.replace(/\D/g, "");
          mocks.filtros.push(["clients.phone", "like", `%${digitos}%`]);
          linhas = linhas.filter((c) => campo(c, "phone").includes(digitos));
        } else {
          mocks.filtros.push(["clients.name", "imatch", termo]);
          const alvo = semAcento(termo);
          linhas = linhas.filter((c) => semAcento(campo(c, "name")).includes(alvo));
        }
      }
      const rows = [...linhas]
        .sort((x, y) => (y.points as number) - (x.points as number))
        .slice(0, quantas + 1)
        .map((c) => {
          const cl = c.clients as Record<string, string>;
          return {
            client_id: c.client_id,
            conta_id: c.id,
            name: cl.name,
            phone: cl.phone,
            points: c.points,
            cashback_cents: c.cashback_cents,
            tier: c.tier,
          };
        });
      return Promise.resolve({ data: rows, error: null });
    },
    from: (tabela: string) => {
      const q: Record<string, unknown> = {};
      for (const m of ["select", "eq", "order", "in", "gt", "filter", "limit"]) q[m] = () => q;
      q.then = (ok: (v: unknown) => unknown, falha?: (e: unknown) => unknown) => {
        const data =
          tabela === "loyalty_rewards"
            ? [{ id: "rw-prod", name: "Pomada", kind: "product", min_tier: "bronze", active: true }]
            : [];
        return Promise.resolve({ data, error: null }).then(ok, falha);
      };
      return q;
    },
  },
}));

await import("@/routes/_authenticated/admin/fidelidade");

const conta = (i: number, nome: string) => ({
  id: `acc-${i}`,
  client_id: `cli-${i}`,
  points: 1000 - i,
  cashback_cents: 0,
  tier: "silver",
  clients: { name: nome, phone: `11900000${String(i).padStart(3, "0")}` },
});

function montar() {
  const Tela = mocks.componente!;
  const cliente = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={cliente}>
      <Tela />
    </QueryClientProvider>,
  );
}

const passar = (ms = 0) => act(() => vi.advanceTimersByTimeAsync(ms));

function preparar() {
  vi.useFakeTimers();
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  Element.prototype.scrollIntoView = () => {};
  mocks.contas = Array.from({ length: 250 }, (_, i) =>
    conta(i + 1, `Cliente ${String(i + 1).padStart(3, "0")}`),
  );
  mocks.filtros = [];
  mocks.falhar = false;
  mocks.loja = "shop-a";
  mocks.redeem.mockReset().mockResolvedValue({ ok: true });
}
function desfazer() {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
}

// a 1ª montagem da tela é lenta sob carga (vários segundos: o React, os componentes e
// a lista de 200 contas rodam frios pela primeira vez): uma montagem de aquecimento
// aqui, com orçamento próprio e o mesmo preparo dos casos, para o primeiro caso não
// pagar esse custo dentro do seu limite; desfeita antes dos casos
beforeAll(async () => {
  preparar();
  try {
    montar();
    await passar();
  } finally {
    desfazer();
  }
}, 60_000);

beforeEach(preparar);
afterEach(desfazer);

describe("Fidelidade: mais contas do que a lista mostra", () => {
  it("lista: 50 por pontos (o teto) com aviso, e a busca acha o 250º", async () => {
    montar();
    await passar();
    // 3661: a lista pede o teto (50); o 50º por pontos aparece, o 51º não, e o aviso "há mais" dispara
    expect(screen.getByText("Cliente 050")).toBeTruthy();
    expect(screen.queryByText("Cliente 051")).toBeNull();
    expect(screen.getByText(/Mostrando 50, por pontos/)).toBeTruthy();

    fireEvent.change(screen.getByLabelText("Buscar cliente por nome ou telefone"), {
      target: { value: "cliente 250" },
    });
    await passar(300);
    await passar(1);
    expect(mocks.filtros.at(-1)?.[0]).toBe("clients.name");
    expect(screen.getByText("Cliente 250")).toBeTruthy();
    expect(screen.queryByText("Cliente 001")).toBeNull();
    expect(screen.queryByText(/Mostrando 50/)).toBeNull();
  });

  it("resgate: acha o 250º pelo telefone e é ele que vai ao servidor", async () => {
    montar();
    const aba = screen.getByRole("tab", { name: /resgates/i });
    fireEvent.mouseDown(aba);
    fireEvent.click(aba);
    await passar();
    expect(screen.getAllByRole("option")).toHaveLength(20);

    fireEvent.change(screen.getByRole("combobox", { name: "Cliente" }), {
      target: { value: "11900000250" },
    });
    await passar(300);
    await passar(1);
    expect(mocks.filtros.at(-1)).toEqual(["clients.phone", "like", "%11900000250%"]);
    const opcao = screen.getByRole("option", { name: /Cliente 250/ });
    expect(opcao.textContent).toContain("750 pts, Prata");
    fireEvent.click(opcao);
    fireEvent.click(screen.getByRole("button", { name: "escolher recompensa" }));
    await passar();
    fireEvent.click(screen.getByRole("button", { name: /resgatar/i }));
    vi.useRealTimers();
    await waitFor(() => expect(mocks.redeem).toHaveBeenCalledTimes(1));
    expect(mocks.redeem.mock.calls[0]![0].data).toMatchObject({
      clientId: "cli-250",
      rewardId: "rw-prod",
    });
  });

  it("troca de loja: a busca digitada não vai para a outra", async () => {
    const Tela = mocks.componente!;
    const cliente = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const tela = () => (
      <QueryClientProvider client={cliente}>
        <Tela />
      </QueryClientProvider>
    );
    const { rerender } = render(tela());
    await passar();
    const campo = () =>
      screen.getByLabelText("Buscar cliente por nome ou telefone") as HTMLInputElement;
    fireEvent.change(campo(), { target: { value: "cliente 250" } });
    await passar(300);
    await passar(1);
    mocks.filtros = [];
    mocks.loja = "shop-b";
    rerender(tela());
    await passar(300);
    await passar(1);

    expect(campo().value).toBe("");
    expect(mocks.filtros).toEqual([]);
  });

  it("falha na leitura avisa, sem dizer que não há clientes", async () => {
    mocks.falhar = true;
    montar();
    await passar();
    expect(screen.getByRole("alert").textContent).toContain(
      "Não foi possível carregar os clientes da fidelidade.",
    );
    expect(screen.queryByText(/Nenhum cliente/)).toBeNull();

    mocks.falhar = false;
    fireEvent.click(screen.getByRole("button", { name: /tentar de novo/i }));
    await passar();
    expect(screen.getByText("Cliente 001")).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
  });
});
