import { cleanup, render, screen } from "@testing-library/react";
import type { ComponentType } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Item 1.306: o banco não entrega estas listas à sessão de suporte (20261124003578). Sem o aviso elas pareceriam vazias.
const m = vi.hoisted(() => ({ loja: { id: "loja-a", timezone: "America/Sao_Paulo" } }));
vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => (opcoes: object) => opcoes,
  Link: () => null,
}));
vi.mock("@/hooks/use-active-shop", () => ({
  useActiveShop: () => ({ shop: m.loja, loading: false }),
}));
vi.mock("@/components/charts/GraficoDistribuicaoNps", () => ({ default: () => null }));
vi.mock("@/integrations/supabase/client", () => {
  const consulta: Record<string, unknown> = {
    then: (ok: (v: unknown) => unknown) =>
      Promise.resolve({ data: [], error: null, count: 0 }).then(ok),
  };
  for (const passo of ["select", "eq", "gte", "order", "range", "ilike"])
    consulta[passo] = () => consulta;
  return { supabase: { from: () => consulta } };
});

import { ClientGroupsDialog } from "@/components/admin/client-groups-dialog";
import { Route as Equipamentos } from "@/routes/_authenticated/admin/equipamentos";
import { Route as Fornecedores } from "@/routes/_authenticated/admin/fornecedores";
import { Route as Grupos } from "@/routes/_authenticated/admin/grupos";
import { Route as Satisfacao } from "@/routes/_authenticated/admin/satisfacao";
import { Route as Tipos } from "@/routes/_authenticated/admin/tipos";

const AVISO = "Esta lista fica oculta para o suporte.";
const abrir = async (rota: unknown) => {
  const Tela = (rota as { component: ComponentType }).component;
  render(<Tela />);
  await vi.waitFor(() => expect(document.querySelector(".animate-spin")).toBeNull());
};
const naAbaDoSuporte = () => window.sessionStorage.setItem("brizu-suporte", "1");

beforeEach(() => window.sessionStorage.clear());
afterEach(cleanup);

describe.each([
  ["fornecedores", Fornecedores],
  ["equipamentos", Equipamentos],
  ["grupos", Grupos],
  ["satisfação", Satisfacao],
])("%s", (_nome, rota) => {
  it("a equipe vê a tela de sempre", async () => {
    await abrir(rota);
    expect(screen.queryByText(AVISO)).toBeNull();
  });

  it("o suporte vê que a lista está oculta, sem busca nem cadastro", async () => {
    naAbaDoSuporte();
    await abrir(rota);
    expect(screen.getAllByText(AVISO)).toHaveLength(1);
    expect(screen.queryAllByRole("button")).toEqual([]);
    expect(screen.queryAllByRole("textbox")).toEqual([]);
  });
});

it("cadastro que o suporte lê continua na tela dele", async () => {
  naAbaDoSuporte();
  await abrir(Tipos);
  expect(screen.queryByText(AVISO)).toBeNull();
});

describe("grupos de um cliente", () => {
  const abrirGrupos = () =>
    render(
      <ClientGroupsDialog
        open
        onOpenChange={vi.fn()}
        shopId="loja-a"
        clientId="c1"
        clientName="Ana"
      />,
    );

  it("a equipe sem grupos vê como criar", async () => {
    abrirGrupos();
    expect(await screen.findByText(/Nenhum grupo cadastrado/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Salvar" })).toBeTruthy();
  });

  it("o suporte não lê que não há grupos, nem salva", async () => {
    naAbaDoSuporte();
    abrirGrupos();
    expect(await screen.findByText(AVISO)).toBeTruthy();
    expect(screen.queryByText(/Nenhum grupo cadastrado/)).toBeNull();
    expect(screen.queryByRole("button", { name: "Salvar" })).toBeNull();
  });
});
