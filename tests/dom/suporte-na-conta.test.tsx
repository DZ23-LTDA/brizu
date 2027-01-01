import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Item 1.165: o que a pessoa vê quando a equipe do Brizu entra na conta dela, e a faixa de quem entrou.
const m = vi.hoisted(() => ({
  acessos: vi.fn(),
  encerrar: vi.fn(),
  sair: vi.fn(),
  situacao: vi.fn(),
}));
vi.mock("@tanstack/react-start", () => ({ useServerFn: (fn: unknown) => fn }));
vi.mock("@/lib/plataforma/suporte-na-conta.functions", () => ({
  suportesDaMinhaConta: m.acessos,
  encerrarSuporteDaMinhaConta: m.encerrar,
  sairDoSuporte: m.sair,
}));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: { rpc: () => ({ maybeSingle: m.situacao }) },
}));

import { AcessosDoSuporte } from "@/components/conta/acessos-do-suporte";
import FaixaDoSuporte from "@/components/conta/faixa-do-suporte";
import { CHAVE_DO_SUPORTE, emSuporte, marcarAbaDoSuporte } from "@/lib/conta/aba-do-suporte";
import { logoutWithLocalCleanup } from "@/lib/conta/logout";

const acesso = (mais: object = {}) => ({
  id: "a1",
  loja: "Studio Lua",
  motivo: "Agenda não abre",
  criada_em: "2026-12-26T12:00:00Z",
  vale_ate: "2026-12-26T12:30:00Z",
  encerrada_em: null,
  aberta: true,
  na_minha_conta: true,
  ...mais,
});
const abrir = (tela: ReactNode) =>
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      {tela}
    </QueryClientProvider>,
  );

beforeEach(() => {
  vi.clearAllMocks();
  window.sessionStorage.clear();
});
afterEach(cleanup);

describe("a pessoa vê e encerra o acesso do suporte", () => {
  it("mostra onde, por quê e o que fica parado, e encerra", async () => {
    m.acessos.mockResolvedValueOnce([acesso()]);
    m.acessos.mockResolvedValue([acesso({ aberta: false, encerrada_em: "2026-12-26T12:05:00Z" })]);
    m.encerrar.mockResolvedValue({ ok: true });
    abrir(<AcessosDoSuporte />);
    expect(await screen.findByText(/está na conta agora · Studio Lua/)).toBeTruthy();
    expect(screen.getByText("Motivo: Agenda não abre")).toBeTruthy();
    expect(screen.getByText(/termina sozinho às .* \(horário deste aparelho\)$/)).toBeTruthy();
    expect(screen.getByText(/ninguém troca a senha/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Encerrar o acesso do suporte" }));
    expect(await screen.findByText(/Acesso encerrado/)).toBeTruthy();
    expect(m.encerrar).toHaveBeenCalledWith({ data: { id: "a1" } });
    await waitFor(() => expect(screen.queryByRole("button")).toBeNull());
  });

  it("não encerrou: não diz que encerrou, e o botão continua", async () => {
    m.acessos.mockResolvedValue([acesso()]);
    m.encerrar.mockRejectedValue(new Error("caiu"));
    abrir(<AcessosDoSuporte />);
    fireEvent.click(await screen.findByRole("button", { name: "Encerrar o acesso do suporte" }));
    expect(await screen.findByRole("alert")).toBeTruthy();
    expect(screen.queryByText(/Acesso encerrado/)).toBeNull();
    expect(screen.getByRole("button", { name: "Encerrar o acesso do suporte" })).toBeTruthy();
  });

  it("falha ao ler não vira 'nunca entrou'", async () => {
    m.acessos.mockRejectedValue(new Error("caiu"));
    abrir(<AcessosDoSuporte />);
    expect(await screen.findByRole("button", { name: /tentar/i })).toBeTruthy();
    expect(screen.queryByText(/nunca entrou/)).toBeNull();
  });

  it("na tela de senha só aparece o acesso aberto", async () => {
    m.acessos.mockResolvedValue([acesso({ aberta: false, encerrada_em: "2026-12-26T12:05:00Z" })]);
    abrir(<AcessosDoSuporte soAberto />);
    await waitFor(() => expect(screen.queryByText("Carregando…")).toBeNull());
    expect(screen.queryByText(/equipe do Brizu/)).toBeNull();
  });
});

describe("a faixa de quem está no suporte", () => {
  it("diz em qual estabelecimento e até quando", async () => {
    m.situacao.mockResolvedValue({
      data: { loja: "Studio Lua", vale_ate: "2026-12-26T12:30:00Z" },
      error: null,
    });
    abrir(<FaixaDoSuporte />);
    const faixa = await screen.findByText(/Você está no suporte de Studio Lua/);
    expect(faixa.textContent).toMatch(/termina às \d{2}:\d{2}, no horário deste aparelho\./);
  });

  it("terminou: avisa e oferece a volta", async () => {
    m.situacao.mockResolvedValue({ data: null, error: { message: "401" }, status: 401 });
    abrir(<FaixaDoSuporte />);
    expect(await screen.findByText(/O acesso do suporte terminou/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Voltar à plataforma" })).toBeTruthy();
  });

  it("sair falhou: a aba continua marcada e a faixa mostra o erro", async () => {
    marcarAbaDoSuporte();
    window.sessionStorage.setItem(CHAVE_DO_SUPORTE, "x");
    m.situacao.mockResolvedValue({ data: { loja: null, vale_ate: "2026-12-26T12:30:00Z" } });
    m.sair.mockRejectedValue(new Error("caiu"));
    abrir(<FaixaDoSuporte />);
    await screen.findByText(/na conta de um cliente/);
    fireEvent.click(screen.getByRole("button", { name: "Sair do suporte" }));
    await waitFor(() => expect(m.sair).toHaveBeenCalled());
    await waitFor(() => expect(screen.queryByText(/na conta de um cliente/)).toBeNull());
    expect(emSuporte()).toBe(true);
    expect(window.sessionStorage.getItem(CHAVE_DO_SUPORTE)).toBe("x");
  });

  it.each([
    ["terminou (token recusado)", { data: null, error: { message: "401" }, status: 401 }, true],
    ["terminou (sem acesso aberto)", { data: null, error: null, status: 200 }, true],
    ["continua aberto", { data: { loja: null, vale_ate: "" }, error: null, status: 200 }, false],
    ["o banco não respondeu", { data: null, error: { message: "caiu" }, status: 0 }, false],
  ])("Sair do painel, e o encerramento falhou: %s", async (_caso, situacao, solta) => {
    marcarAbaDoSuporte();
    m.sair.mockRejectedValue(new Error("recusado"));
    m.situacao.mockResolvedValue(situacao);
    const limpar = vi.fn();
    const r = await logoutWithLocalCleanup({ signOut: vi.fn(), clearLocalState: limpar });
    expect(r.ok).toBe(solta);
    expect(emSuporte()).toBe(!solta);
    expect(limpar).toHaveBeenCalledTimes(solta ? 1 : 0);
  });

  it("ATAQUE: acabou a sessão, mas a aba continua do suporte e não vira a conta de quem abriu", () => {
    marcarAbaDoSuporte();
    window.sessionStorage.removeItem(CHAVE_DO_SUPORTE);
    expect(emSuporte()).toBe(true);
  });
});
