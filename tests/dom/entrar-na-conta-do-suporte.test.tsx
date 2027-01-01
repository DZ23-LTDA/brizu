import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { ComponentType, ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Item 1.165: a conta abriu no servidor, mas esta aba não conseguiu guardar a sessão.
const m = vi.hoisted(() => ({
  opcoes: vi.fn(),
  entrar: vi.fn(),
  encerrar: vi.fn(),
  guardar: vi.fn(),
}));
vi.mock("@tanstack/react-start", () => ({ useServerFn: (fn: unknown) => fn }));
vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => (opcoes: object) => ({
    ...opcoes,
    useSearch: () => ({ usuario: "00000000-0000-4000-8000-000000000001" }),
  }),
  Link: ({ to, children }: { to: string; children: ReactNode }) => <a href={to}>{children}</a>,
}));
vi.mock("@/lib/plataforma/suporte-na-conta.functions", () => ({
  opcoesDoSuporte: m.opcoes,
  entrarNaConta: m.entrar,
  encerrarSuporteDaMinhaConta: m.encerrar,
}));
vi.mock("@/integrations/supabase/client", () => ({
  createSupabaseClient: () => ({ auth: { setSession: m.guardar } }),
}));

import { emSuporte } from "@/lib/conta/aba-do-suporte";
import { Route } from "@/routes/_authenticated/platform.entrar-na-conta";

const Tela = (Route as unknown as { component: ComponentType }).component;

async function tentar() {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <Tela />
    </QueryClientProvider>,
  );
  fireEvent.change(await screen.findByLabelText(/Motivo/), { target: { value: "agenda" } });
  fireEvent.click(screen.getByRole("button", { name: "Entrar na conta" }));
  return screen.findByRole("alert");
}

beforeEach(() => {
  vi.clearAllMocks();
  window.sessionStorage.clear();
  m.opcoes.mockResolvedValue({ usuario: "u1", email: "pessoa@prova.invalid", lojas: [] });
  m.entrar.mockResolvedValue({
    id: "a1",
    access_token: "a",
    refresh_token: "r",
    vale_ate: "",
    avisada: true,
  });
  m.guardar.mockResolvedValue({ error: { message: "sem armazenamento" } });
});
afterEach(cleanup);

describe("a aba não conseguiu entrar", () => {
  it("encerra o acesso que abriu e diz que encerrou", async () => {
    m.encerrar.mockResolvedValue({ ok: true });
    expect((await tentar()).textContent).toContain("O acesso já foi encerrado");
    expect(m.encerrar).toHaveBeenCalledWith({ data: { id: "a1" } });
    expect(emSuporte()).toBe(false);
  });

  it("ATAQUE: navegador que bloqueia o armazenamento não deixa o acesso aberto", async () => {
    m.encerrar.mockResolvedValue({ ok: true });
    const bloqueado = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("bloqueado");
    });
    expect((await tentar()).textContent).toContain("O acesso já foi encerrado");
    bloqueado.mockRestore();
    expect(m.encerrar).toHaveBeenCalledWith({ data: { id: "a1" } });
    expect(m.guardar).not.toHaveBeenCalled();
  });

  it("nem encerrar deu certo: diz que ficou aberto e até quando", async () => {
    m.encerrar.mockRejectedValue(new Error("caiu"));
    expect((await tentar()).textContent).toContain("o acesso ficou aberto");
    expect(emSuporte()).toBe(false);
  });
});
