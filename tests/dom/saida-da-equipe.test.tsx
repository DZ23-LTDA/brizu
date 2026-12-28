import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

/* R64-G, fatia 1: o que a dona vê e o que a pessoa da equipe consegue fazer na saída. */
const m = vi.hoisted(() => ({
  rpc: vi.fn(),
  loja: { id: "loja-1", name: "Studio Prova", owner_id: "dona" } as unknown,
  usuario: { id: "bia" } as unknown,
}));
vi.mock("@/integrations/supabase/client", () => ({ supabase: { rpc: m.rpc } }));
vi.mock("@tanstack/react-router", () => ({
  Link: ({ to, children }: { to: string; children: ReactNode }) => <a href={to}>{children}</a>,
}));
vi.mock("@/hooks/use-active-shop", () => ({ useActiveShop: () => ({ shop: m.loja }) }));
vi.mock("@/hooks/use-auth", () => ({ useAuth: () => ({ user: m.usuario }) }));

const { DescricaoDeDesativar } = await import("@/components/admin/descricao-de-desativar");
const { GoogleDeQuemSaiu } = await import("@/components/admin/google-de-quem-saiu");
const { CartaoSairDaEquipe } = await import("@/components/conta/cartao-sair-da-equipe");

const mostrar = (ui: ReactNode) =>
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      {ui}
    </QueryClientProvider>,
  );
const carla = { professional_id: "p1", nome: "Carla", ativo: false };

beforeEach(() => {
  m.rpc.mockReset();
  m.usuario = { id: "bia" };
});

describe("Google de quem não tem acesso ao painel", () => {
  it("sem nenhuma conexão assim, nada aparece", async () => {
    m.rpc.mockResolvedValue({ data: [], error: null });
    const { container } = mostrar(<GoogleDeQuemSaiu shopId="loja-1" />);
    await waitFor(() => expect(m.rpc).toHaveBeenCalled());
    expect(container.textContent).toBe("");
  });

  it("a dona vê o nome da pessoa e desliga depois de confirmar", async () => {
    m.rpc.mockResolvedValueOnce({ data: [carla], error: null });
    m.rpc.mockResolvedValue({ data: [], error: null });
    mostrar(<GoogleDeQuemSaiu shopId="loja-1" />);
    await userEvent.click(
      await screen.findByRole("button", { name: "Desligar o Google de Carla" }),
    );
    expect(m.rpc).toHaveBeenCalledTimes(1);
    await userEvent.click(screen.getByRole("button", { name: "Desligar o Google" }));
    await waitFor(() =>
      expect(m.rpc).toHaveBeenCalledWith("brizu_desligar_google_sem_acesso", {
        _shop_id: "loja-1",
        _professional_id: "p1",
      }),
    );
    await waitFor(() => expect(screen.queryByText(/Carla/)).toBeNull());
  });

  it("ATAQUE: leitura que falha nunca parece que ninguém recebe", async () => {
    m.rpc.mockResolvedValue({ data: null, error: { message: "caiu" } });
    mostrar(<GoogleDeQuemSaiu shopId="loja-1" />);
    expect(await screen.findByText(/Não foi possível conferir/)).toBeTruthy();
  });

  it("a pergunta de desativar diz que o Google não volta sozinho e aponta o bloqueio para férias", () => {
    const { container } = mostrar(
      <DescricaoDeDesativar aviso="Corte fica sem ninguém." abreAcessos />,
    );
    const texto = container.textContent;
    expect(screen.getByRole("link", { name: "Acessos" }).getAttribute("href")).toBe(
      "/admin/acessos",
    );
    expect(texto).toContain("Corte fica sem ninguém.");
    expect(texto).toMatch(/não volta sozinho/);
    expect(texto).toMatch(/não tira o acesso ao painel/);
    expect(texto).toMatch(/férias ou folga, use um bloqueio na Agenda\.$/);
  });

  it("quem não abre Acessos (a gerente) não recebe um link que a mandaria embora", () => {
    mostrar(<DescricaoDeDesativar abreAcessos={false} />);
    expect(screen.queryByRole("link")).toBeNull();
    expect(screen.getByText(/não tira o acesso ao painel: isso é em Acessos\./)).toBeTruthy();
  });
});

describe("sair da equipe", () => {
  it("a dona principal não vê o cartão", () => {
    m.usuario = { id: "dona" };
    expect(mostrar(<CartaoSairDaEquipe tela="admin" />).container.textContent).toBe("");
  });

  it("só sai depois de confirmar, e o erro do banco aparece na pergunta", async () => {
    m.rpc.mockResolvedValue({ data: null, error: { message: "DONA_NAO_SAI" } });
    mostrar(<CartaoSairDaEquipe tela="professional" />);
    await userEvent.click(screen.getByRole("button", { name: "Sair da equipe" }));
    expect(m.rpc).not.toHaveBeenCalled();
    expect(screen.getByText(/combine com a gestão quem vai atender/)).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: "Sair da equipe" }));
    expect(await screen.findByText(/Transfira para outra pessoa antes de sair/)).toBeTruthy();
    expect(m.rpc).toHaveBeenCalledWith("brizu_sair_da_equipe", { _shop_id: "loja-1" });
  });

  it("sem o registro, a saída não acontece, e a pessoa lê que nada mudou", async () => {
    const message = "Não foi possível registrar a mudança na equipe. Nada mudou. Tente de novo.";
    m.rpc.mockResolvedValue({ data: null, error: { code: "P0001", details: "23514", message } });
    mostrar(<CartaoSairDaEquipe tela="professional" />);
    await userEvent.click(screen.getByRole("button", { name: "Sair da equipe" }));
    await userEvent.click(screen.getByRole("button", { name: "Sair da equipe" }));
    expect(await screen.findByText(message)).toBeTruthy();
  });
});
