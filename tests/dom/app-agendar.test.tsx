// /app/agendar: as lojas das fichas do cliente vêm da vitrine pública
// (marketplace_shops), nunca de public.shops (RLS só de membros e da dona: o
// cliente puro sempre via "não vinculada").
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { ComponentType } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

type Resposta = { data: unknown; error: { message: string } | null };
const banco = vi.hoisted(() => ({
  fichas: [] as Resposta[],
  vitrine: [] as Resposta[],
  tabelas: [] as string[],
  filtros: [] as string[],
  pedidas: [] as string[][],
}));

vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => (opcoes: unknown) => ({ options: opcoes }),
}));
// um objeto de usuário novo a cada render, de propósito: a tela não pode
// recarregar sem parar por causa da referência (depende só do id)
vi.mock("@/hooks/use-auth", () => ({ useAuth: () => ({ user: { id: "u-1" } }) }));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    from: (tabela: string) => {
      banco.tabelas.push(tabela);
      if (tabela === "clients")
        return {
          select: () => ({
            or: (filtro: string) => {
              banco.filtros.push(filtro);
              return Promise.resolve(banco.fichas.shift() ?? { data: [], error: null });
            },
          }),
        };
      if (tabela === "marketplace_shops")
        return {
          select: () => ({
            in: (_coluna: string, ids: string[]) => {
              banco.pedidas.push([...ids]);
              return Promise.resolve(banco.vitrine.shift() ?? { data: [], error: null });
            },
          }),
        };
      throw new Error(`leitura de ${tabela}`);
    },
  },
}));

const modulo = await import("@/routes/_authenticated/app/agendar");
const Pagina = (modulo.Route as unknown as { options: { component: ComponentType } }).options
  .component;

afterEach(() => {
  cleanup();
  banco.fichas = [];
  banco.vitrine = [];
  banco.tabelas = [];
  banco.filtros = [];
  banco.pedidas = [];
  vi.restoreAllMocks();
});

describe("/app/agendar", () => {
  it("cliente de uma loja da vitrine: o link para agendar nela, sem ler public.shops", async () => {
    banco.fichas = [{ data: [{ shop_id: "s1" }], error: null }];
    banco.vitrine = [
      { data: [{ id: "s1", slug: "studio-prova", name: "Studio Prova" }], error: null },
    ];
    render(<Pagina />);
    const link = await screen.findByRole("link", { name: "Abrir agendamento" });
    expect(link.getAttribute("href")).toBe("/agendar/studio-prova");
    expect(banco.tabelas).not.toContain("shops");
    // uma leitura das fichas e uma da vitrine, sem recarregar em laço
    await new Promise((ok) => setTimeout(ok, 30));
    expect(banco.tabelas).toEqual(["clients", "marketplace_shops"]);
    // as duas formas de vínculo da ficha; a vitrine só é consultada pelas lojas das fichas
    expect(banco.filtros).toEqual(["auth_user_id.eq.u-1,user_id.eq.u-1"]);
    expect(banco.pedidas).toEqual([["s1"]]);
  });

  it("fichas em duas lojas: um link por loja, com o nome, sem repetir nem pedir id nulo", async () => {
    banco.fichas = [
      {
        data: [{ shop_id: "s1" }, { shop_id: "s2" }, { shop_id: "s1" }, { shop_id: null }],
        error: null,
      },
    ];
    banco.vitrine = [
      {
        data: [
          { id: "s2", slug: "beta", name: "Beta" },
          { id: "s1", slug: "alfa", name: "Alfa" },
          { id: "s1", slug: "alfa", name: "Alfa" },
        ],
        error: null,
      },
    ];
    render(<Pagina />);
    expect(
      (await screen.findByRole("link", { name: "Agendar em Alfa" })).getAttribute("href"),
    ).toBe("/agendar/alfa");
    expect(screen.getByRole("link", { name: "Agendar em Beta" }).getAttribute("href")).toBe(
      "/agendar/beta",
    );
    expect(screen.getAllByRole("link")).toHaveLength(2);
    expect(screen.getByText("Escolha em qual estabelecimento quer marcar o horário.")).toBeTruthy();
    expect(banco.pedidas).toEqual([["s1", "s2"]]);
  });

  it("sem ficha: a frase de conta não vinculada", async () => {
    banco.fichas = [{ data: [], error: null }];
    render(<Pagina />);
    expect(await screen.findByText(/ainda não está vinculada/)).toBeTruthy();
  });

  it("loja fora da vitrine: diz isso, sem link e sem 'não vinculada'", async () => {
    banco.fichas = [{ data: [{ shop_id: "s1" }], error: null }];
    banco.vitrine = [{ data: [], error: null }];
    render(<Pagina />);
    expect(await screen.findByText(/não está recebendo agendamentos pelo app/)).toBeTruthy();
    expect(screen.queryByRole("link")).toBeNull();
    expect(screen.queryByText(/ainda não está vinculada/)).toBeNull();
  });

  it("falha na leitura: aviso com Tentar de novo (nunca 'não vinculada'); tentar de novo carrega", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    banco.fichas = [
      { data: null, error: { message: "permission denied for table clients" } },
      { data: [{ shop_id: "s1" }], error: null },
    ];
    banco.vitrine = [
      { data: [{ id: "s1", slug: "studio-prova", name: "Studio Prova" }], error: null },
    ];
    render(<Pagina />);
    const alerta = await screen.findByRole("alert");
    expect(alerta.textContent).toContain("Não foi possível carregar seus estabelecimentos agora.");
    expect(alerta.textContent).not.toContain("permission denied");
    expect(screen.queryByText(/ainda não está vinculada/)).toBeNull();
    expect(log).toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Tentar de novo" }));
    expect(await screen.findByRole("link", { name: "Abrir agendamento" })).toBeTruthy();
  });

  it("falha na vitrine também vira o aviso, não 'fora da vitrine'", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    banco.fichas = [{ data: [{ shop_id: "s1" }], error: null }];
    banco.vitrine = [{ data: null, error: { message: "timeout" } }];
    render(<Pagina />);
    expect(await screen.findByRole("alert")).toBeTruthy();
    expect(screen.queryByText(/não está recebendo/)).toBeNull();
  });
});
