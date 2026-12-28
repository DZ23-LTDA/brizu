/** Cartão "Segundo fator" do perfil, com os códigos de recuperação, e o convite da chave de acesso depois do cadastro. */
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const conta = (extra = {}) => ({
  id: "user-1",
  email: "dona@exemplo.com",
  email_confirmed_at: "2026-11-01T00:00:00Z",
  created_at: new Date().toISOString(),
  ...extra,
});
const m = vi.hoisted(() => ({
  meu: vi.fn(),
  pedir: vi.fn(),
  ligar: vi.fn(),
  desligar: vi.fn(),
  gerar: vi.fn(),
  chaves: vi.fn(),
  unenroll: vi.fn(),
  signOut: vi.fn(async () => ({})),
  navegar: vi.fn(),
  usuario: null as unknown,
}));
vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => (opcoes: object) => opcoes,
  useNavigate: () => m.navegar,
  useLocation: () => ({ pathname: "/app/perfil" }),
  Link: ({ to, children }: { to: string; children: React.ReactNode }) => (
    <a href={to}>{children}</a>
  ),
}));
vi.mock("@tanstack/react-start", () => ({ useServerFn: (fn: unknown) => fn }));
vi.mock("@/lib/conta/segundo-fator.functions", () => ({
  meuSegundoFator: m.meu,
  pedirCodigoDoSegundoFator: m.pedir,
  ligarCodigoPorEmail: m.ligar,
  desligarCodigoPorEmail: m.desligar,
  gerarMeusCodigosDeRecuperacao: m.gerar,
}));
vi.mock("@/lib/conta/passkeys.functions", () => ({
  listMyPasskeys: m.chaves,
  pedirCodigoDaPasskey: vi.fn(),
}));
vi.mock("@/hooks/use-passkey", () => ({
  usePasskey: () => ({ register: vi.fn() }),
  usePasskeySupport: () => ({ supported: true, platform: true }),
}));
vi.mock("@/hooks/use-auth", () => ({ useAuth: () => ({ user: m.usuario }) }));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    auth: {
      signOut: m.signOut,
      mfa: {
        listFactors: async () => ({ data: { totp: [{ id: "f1" }] }, error: null }),
        unenroll: m.unenroll,
      },
    },
  },
}));

import { CartaoSegundoFator } from "@/components/conta/cartao-segundo-fator";
import { Route } from "@/routes/_authenticated/conta.segundo-fator";
import { ConviteChaveDeAcesso } from "@/components/conta/convite-chave-de-acesso";

const clicar = (nome: string) => fireEvent.click(screen.getByRole("button", { name: nome }));

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  m.usuario = conta();
  m.meu.mockResolvedValue({ fator: "nenhum", codigosRestantes: 0 });
  m.pedir.mockResolvedValue({ ok: true });
  m.chaves.mockResolvedValue([]);
});
afterEach(() => cleanup());

describe("cartão Segundo fator", () => {
  it("conta sem e-mail verdadeiro lê o que falta, sem botão", () => {
    m.usuario = conta({ email: "5511999999999@dz23.local" });
    render(<CartaoSegundoFator />);
    expect(
      screen.getByText("Para usar o segundo fator, confirme antes um e-mail."),
    ).toBeInTheDocument();
    expect(screen.queryByRole("button")).toBeNull();
    expect(m.meu).not.toHaveBeenCalled();
  });

  it("conta que o banco recusa: mostra o motivo e não oferece ligar", async () => {
    m.meu.mockResolvedValue({ fator: "nenhum", recusa: "Outro aparelho…", codigosRestantes: 0 });
    render(<CartaoSegundoFator />);
    expect(await screen.findByText("Outro aparelho…")).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Usar aplicativo autenticador" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Receber código por e-mail" })).toBeNull();
  });

  it("desligado: aplicativo ou e-mail; pelo e-mail pede o código antes de ligar", async () => {
    render(<CartaoSegundoFator />);
    expect(
      await screen.findByRole("link", { name: "Usar aplicativo autenticador" }),
    ).toHaveAttribute("href", "/conta/segundo-fator");
    clicar("Receber código por e-mail");
    fireEvent.change(await screen.findByLabelText("Código de 6 números"), {
      target: { value: "482913" },
    });
    m.ligar.mockResolvedValue({ ok: true });
    m.meu.mockResolvedValue({ fator: "email", codigosRestantes: 0 });
    clicar("Ligar");
    expect(
      await screen.findByText(/mandamos um código para o seu e-mail quando/),
    ).toBeInTheDocument();
    expect(m.ligar).toHaveBeenCalledWith({ data: { codigo: "482913" } });
    expect(screen.getByText(/Você não tem nenhum/)).toBeInTheDocument();
  });

  it("gera os códigos, mostra uma vez e some depois de guardar", async () => {
    m.meu.mockResolvedValue({ fator: "aplicativo", codigosRestantes: 3 });
    m.gerar.mockResolvedValue({ ok: true, codigos: ["AAAA-BBBB-CCCC", "DDDD-EEEE-FFFF"] });
    render(<CartaoSegundoFator />);
    expect(await screen.findByText(/Você tem 3 códigos/)).toBeInTheDocument();
    clicar("Gerar códigos novos");
    const lista = await screen.findByRole("list", { name: "Códigos de recuperação" });
    expect(within(lista).getAllByRole("listitem")).toHaveLength(2);
    clicar("Já guardei");
    await waitFor(() => expect(screen.queryByText("AAAA-BBBB-CCCC")).toBeNull());
  });

  it("desligar pede confirmação; o aplicativo de sessão sem código manda entrar de novo", async () => {
    m.meu.mockResolvedValue({ fator: "aplicativo", codigosRestantes: 3 });
    m.unenroll.mockResolvedValue({ error: { code: "insufficient_aal" } });
    render(<CartaoSegundoFator />);
    fireEvent.click(await screen.findByRole("button", { name: "Desligar" }));
    const dialogo = await screen.findByRole("alertdialog");
    expect(m.unenroll).not.toHaveBeenCalled();
    fireEvent.click(within(dialogo).getByRole("button", { name: "Desligar" }));
    fireEvent.click(await screen.findByRole("button", { name: "Entrar de novo" }));
    await waitFor(() =>
      expect(m.navegar).toHaveBeenCalledWith({ to: "/login", search: { redirect: "/app/perfil" } }),
    );
  });

  it("erro ao carregar não vira 'desligado'", async () => {
    m.meu.mockRejectedValueOnce(new Error("x"));
    render(<CartaoSegundoFator />);
    expect(await screen.findByRole("alert")).toBeInTheDocument();
    expect(screen.queryByText(/Está desligado/)).toBeNull();
    clicar("Tentar de novo");
    expect(await screen.findByText(/Está desligado/)).toBeInTheDocument();
  });
});

describe("convite da chave de acesso", () => {
  it("conta nova sem chave: convida, e 'Agora não' não volta", async () => {
    render(<ConviteChaveDeAcesso />);
    expect(
      await screen.findByRole("button", { name: "Criar chave de acesso" }),
    ).toBeInTheDocument();
    clicar("Agora não");
    cleanup();
    m.chaves.mockClear();
    render(<ConviteChaveDeAcesso />);
    expect(m.chaves).not.toHaveBeenCalled();
    expect(screen.queryByRole("region")).toBeNull();
  });

  it.each([
    ["conta antiga", { created_at: "2025-01-01T00:00:00Z" }],
    ["conta só com WhatsApp", { email: "5511@dz23.local" }],
  ])("%s não é interrompida", (_n, extra) => {
    m.usuario = conta(extra);
    render(<ConviteChaveDeAcesso />);
    expect(m.chaves).not.toHaveBeenCalled();
  });

  it("quem já tem chave não recebe o convite", async () => {
    m.chaves.mockResolvedValue([{ id: "pk" }]);
    render(<ConviteChaveDeAcesso />);
    await waitFor(() => expect(m.chaves).toHaveBeenCalled());
    expect(screen.queryByRole("button", { name: "Criar chave de acesso" })).toBeNull();
  });
});

it("conta sem e-mail verdadeiro não liga o aplicativo nem pelo endereço direto", () => {
  m.usuario = conta({ email: "wa_5511977770001@dz23.local" });
  const Pagina = (Route as unknown as { component: () => React.ReactElement }).component;
  render(<Pagina />);
  expect(screen.getByRole("heading")).toHaveTextContent("Primeiro, coloque um e-mail na conta");
  expect(screen.getByRole("link", { name: "Colocar o e-mail" })).toHaveAttribute(
    "href",
    "/app/perfil",
  );
});
