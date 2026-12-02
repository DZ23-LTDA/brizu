import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const LOJA_A = "00000000-0000-4000-8000-00000000000a";
const LOJA_B = "00000000-0000-4000-8000-00000000000b";
const DONO = "00000000-0000-4000-8000-0000000000d0";

type Opcoes = {
  component: () => ReactNode;
  validateSearch: (s: Record<string, unknown>) => { loja?: string };
};
const mocks = vi.hoisted(() => ({
  opcoes: null as Opcoes | null,
  search: {} as { loja?: string },
  ativa: { shopId: null as string | null, loading: false },
  // vínculos de quem está logado: shop_id -> papel
  vinculos: {} as Record<string, string>,
  // estado do plano por loja
  planos: {} as Record<string, string | null>,
  lojasLidas: [] as string[],
  papeisPedidos: [] as string[][],
  erroVinculo: false,
  // shops.owner_id por loja
  donas: {} as Record<string, string>,
}));

vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => (opcoes: Opcoes) => {
    mocks.opcoes = opcoes;
    return { ...opcoes, useSearch: () => mocks.search };
  },
  Link: ({ children }: { children: ReactNode }) => <a href="#">{children}</a>,
}));
vi.mock("@/hooks/use-auth", () => ({ useAuth: () => ({ user: { id: DONO }, loading: false }) }));
vi.mock("@/hooks/use-active-shop", () => ({ useActiveShop: () => mocks.ativa }));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    from: (tabela: string) => {
      const filtros: Record<string, unknown> = {};
      const consulta = {
        select: () => consulta,
        eq: (coluna: string, valor: unknown) => {
          filtros[coluna] = valor;
          return consulta;
        },
        in: (coluna: string, valores: string[]) => {
          if (coluna === "role") mocks.papeisPedidos.push(valores);
          filtros[coluna] = valores;
          return consulta;
        },
        limit: () => consulta,
        maybeSingle: async () => {
          if (tabela === "shop_members") {
            if (mocks.erroVinculo) return { data: null, error: { message: "rede caiu" } };
            const loja = filtros.shop_id as string;
            const papel = mocks.vinculos[loja];
            const papeis = filtros.role as string[] | undefined;
            const ok = filtros.user_id === DONO && papel && (!papeis || papeis.includes(papel));
            return { data: ok ? { shop_id: loja } : null, error: null };
          }
          if (tabela === "shops" && "owner_id" in filtros) {
            // conferência de dona por shops.owner_id
            const ok = mocks.donas[filtros.id as string] === filtros.owner_id;
            return { data: ok ? { id: filtros.id } : null, error: null };
          }
          if (tabela === "shops") {
            const loja = filtros.id as string;
            mocks.lojasLidas.push(loja);
            return {
              data: loja in mocks.planos ? { plan_status: mocks.planos[loja] } : null,
              error: null,
            };
          }
          throw new Error(`tabela inesperada: ${tabela}`);
        },
      };
      return consulta;
    },
  },
}));

await import("@/routes/_authenticated/app/pagamento.sucesso");

function renderizar() {
  const Tela = mocks.opcoes!.component;
  const cliente = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={cliente}>
      <Tela />
    </QueryClientProvider>,
  );
}

describe("tela de sucesso do pagamento: qual loja", () => {
  beforeEach(() => {
    mocks.search = {};
    mocks.ativa = { shopId: LOJA_A, loading: false };
    mocks.vinculos = { [LOJA_A]: "owner", [LOJA_B]: "owner" };
    // A ainda sem plano; B acabou de ser paga
    mocks.planos = { [LOJA_A]: "canceled", [LOJA_B]: "active" };
    mocks.lojasLidas = [];
    mocks.papeisPedidos = [];
    mocks.erroVinculo = false;
    mocks.donas = {};
  });

  it("dona registrada só em shops.owner_id (sem linha em shop_members) é reconhecida", async () => {
    mocks.vinculos = { [LOJA_A]: "owner" };
    mocks.donas = { [LOJA_B]: DONO };
    mocks.search = { loja: LOJA_B };
    renderizar();
    expect(await screen.findByText("Pagamento aprovado")).toBeInTheDocument();
    expect(mocks.lojasLidas).toEqual([LOJA_B]);
  });

  it("dono de duas lojas que pagou a B vê o estado da B, não o da loja ativa", async () => {
    mocks.search = { loja: LOJA_B };
    renderizar();
    expect(await screen.findByText("Pagamento aprovado")).toBeInTheDocument();
    expect(mocks.lojasLidas).toEqual([LOJA_B]);
    expect(mocks.papeisPedidos[0]).toEqual(["owner", "admin", "manager"]);
  });

  it("o inverso também: a B sem plano não vira aprovado porque a A está ativa", async () => {
    mocks.planos = { [LOJA_A]: "active", [LOJA_B]: "canceled" };
    mocks.search = { loja: LOJA_B };
    renderizar();
    await waitFor(() => expect(mocks.lojasLidas).toContain(LOJA_B));
    expect(screen.queryByText("Pagamento aprovado")).not.toBeInTheDocument();
    expect(mocks.lojasLidas).not.toContain(LOJA_A);
  });

  it("?loja= de uma loja alheia é ignorado: cai na loja ativa", async () => {
    mocks.vinculos = { [LOJA_A]: "owner" };
    mocks.search = { loja: LOJA_B };
    renderizar();
    await waitFor(() => expect(mocks.lojasLidas).toEqual([LOJA_A]));
    expect(screen.queryByText("Pagamento aprovado")).not.toBeInTheDocument();
  });

  it("recepção da loja paga não vê o estado do plano por ela", async () => {
    mocks.vinculos = { [LOJA_A]: "owner", [LOJA_B]: "reception" };
    mocks.search = { loja: LOJA_B };
    renderizar();
    await waitFor(() => expect(mocks.lojasLidas).toEqual([LOJA_A]));
  });

  it("se a conferência do vínculo falhar, não cai na loja ativa", async () => {
    // A ativa e paga; a conferência de B falha: não pode dizer "aprovado" pela A
    mocks.planos = { [LOJA_A]: "active", [LOJA_B]: "canceled" };
    mocks.erroVinculo = true;
    mocks.search = { loja: LOJA_B };
    renderizar();
    expect(await screen.findByText("Não conseguimos conferir agora")).toBeInTheDocument();
    await new Promise((r) => setTimeout(r, 50));
    expect(mocks.lojasLidas).toEqual([]);
    expect(screen.queryByText("Pagamento aprovado")).not.toBeInTheDocument();
  });

  it("sem ?loja= e sem loja ativa: não afirma nada", async () => {
    mocks.ativa = { shopId: null, loading: false };
    renderizar();
    expect(await screen.findByText("Ainda não confirmamos")).toBeInTheDocument();
    expect(mocks.lojasLidas).toEqual([]);
  });

  it("só aceita uuid em ?loja=", () => {
    const validar = mocks.opcoes!.validateSearch;
    expect(validar({ loja: LOJA_B })).toEqual({ loja: LOJA_B });
    expect(validar({ loja: "qualquer coisa" })).toEqual({ loja: undefined });
    expect(validar({ loja: 123 })).toEqual({ loja: undefined });
  });
});
