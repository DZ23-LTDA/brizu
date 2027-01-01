// O link dos e-mails da gestão (/escolher-contexto?loja=...&tela=hoje): leva ao Hoje do estabelecimento certo, com ou sem sessão.
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { sanitizeInternalRedirect } from "@/lib/conta/safe-redirect";
import {
  buscaDoEnderecoDoPainel,
  lerBuscaDoContexto,
  linkParaATelaDaLoja,
  telaDoHorario,
} from "@/lib/loja/link-para-a-tela";

type Contexto = { key: string; kind: string; shopId?: string; label: string; path: string };
const m = vi.hoisted(() => ({
  navegar: vi.fn(),
  ativar: vi.fn(),
  busca: {} as Record<string, unknown>,
  user: null as { id: string } | null,
  contextos: [] as unknown[],
  erro: false,
  recarregar: vi.fn(),
}));
vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => (o: object) => ({ ...o, options: o, useSearch: () => m.busca }),
  useNavigate: () => m.navegar,
}));
vi.mock("@/hooks/use-auth", () => ({ useAuth: () => ({ user: m.user, loading: false }) }));
vi.mock("@/hooks/use-contexts", () => ({
  useUserContexts: () => ({
    contexts: m.contextos,
    setActive: m.ativar,
    loading: false,
    erro: m.erro,
    recarregar: m.recarregar,
  }),
}));

const { Route } = await import("@/routes/escolher-contexto");
const Tela = (Route as unknown as { options: { component: () => React.JSX.Element } }).options
  .component;

const LOJAS: Contexto[] = ["a", "b"].map((id) => ({
  key: `admin:owner:${id}`,
  kind: "admin",
  shopId: id,
  label: `Loja ${id}`,
  path: "/admin",
}));
const abrir = (endereco: string) => {
  m.busca = lerBuscaDoContexto(
    Object.fromEntries(new URL(endereco, "https://example.invalid").searchParams),
  );
  render(<Tela />);
};

beforeEach(() => {
  vi.clearAllMocks();
  m.user = { id: "dona" };
  m.contextos = LOJAS;
  m.erro = false;
});
afterEach(cleanup);

it("dona de dois estabelecimentos: abre o do aviso, não o último usado", () => {
  abrir(linkParaATelaDaLoja("b", "hoje"));
  expect(m.ativar).toHaveBeenCalledWith("admin:owner:b");
  expect(m.navegar).toHaveBeenCalledWith({ to: "/admin/hoje", replace: true });
});

it("sem sessão: entra e volta para o mesmo aviso", () => {
  m.user = null;
  m.contextos = [];
  abrir(linkParaATelaDaLoja("b", "hoje"));
  const { to, search } = m.navegar.mock.calls[0]![0];
  expect(to).toBe("/login");
  // o que a tela de login faz com o destino
  const volta = sanitizeInternalRedirect(search.redirect);
  cleanup();
  m.navegar.mockClear();
  m.user = { id: "dona" };
  m.contextos = LOJAS;
  abrir(volta!);
  expect(m.navegar).toHaveBeenCalledWith({ to: "/admin/hoje", replace: true });
});

it("quem não é mais da equipe do estabelecimento lê que não tem acesso, e escolhe como sempre", () => {
  abrir(linkParaATelaDaLoja("de-outra-pessoa", "hoje"));
  expect(m.ativar).not.toHaveBeenCalled();
  expect(m.navegar).not.toHaveBeenCalled();
  expect(screen.getAllByText("Loja a").length).toBeGreaterThan(0);
  expect(screen.getByRole("status").textContent).toBe(
    "Você não tem mais acesso a este estabelecimento.",
  );
});

it("saiu da equipe e só tem a conta de cliente: não entra calado, e nada do estabelecimento aparece", () => {
  m.contextos = [
    { key: "customer:customer", kind: "customer", label: "Minha conta", path: "/app" },
  ];
  abrir(linkParaATelaDaLoja("b", "agenda"));
  expect(m.navegar).not.toHaveBeenCalled();
  expect(screen.getByText("Você não tem mais acesso a este estabelecimento.")).toBeTruthy();
  expect(screen.queryByText(/Loja b/)).toBeNull();
});

it("os vínculos não carregaram: não afirma que o acesso acabou, e deixa tentar de novo", () => {
  m.contextos = [];
  m.erro = true;
  abrir(linkParaATelaDaLoja("b", "agenda"));
  expect(screen.queryByText(/não tem mais acesso/)).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Tentar de novo" }));
  expect(m.recarregar).toHaveBeenCalledTimes(1);
});

it("o horário do aviso vai junto, para a gestão e para o profissional", () => {
  const tela = telaDoHorario("11111111-1111-4111-8111-111111111111", "2026-12-25T14:00:00Z");
  const search = { aviso: "11111111-1111-4111-8111-111111111111_1798207200" };
  abrir(linkParaATelaDaLoja("b", tela));
  expect(m.navegar).toHaveBeenCalledWith({ to: "/admin/agenda", search, replace: true });
  cleanup();
  m.contextos = [
    {
      ...LOJAS[1]!,
      key: "professional:professional:b",
      kind: "professional",
      path: "/professional",
    },
  ];
  abrir(linkParaATelaDaLoja("b", tela));
  expect(m.navegar).toHaveBeenLastCalledWith({ to: "/professional/agenda", search, replace: true });
});

it("volta do provedor: tela de dentro de outra, com o que ele devolveu, com e sem sessão", () => {
  const link = linkParaATelaDaLoja("b", "configuracoes/recebimentos?stripe=return");
  m.user = null;
  m.contextos = [];
  abrir(link);
  const volta = sanitizeInternalRedirect(m.navegar.mock.calls[0]![0].search.redirect);
  cleanup();
  m.navegar.mockClear();
  m.user = { id: "dona" };
  m.contextos = LOJAS;
  abrir(volta!);
  expect(m.ativar).toHaveBeenCalledWith("admin:owner:b");
  expect(m.navegar).toHaveBeenCalledWith({
    to: "/admin/configuracoes/recebimentos",
    search: { stripe: "return" },
    replace: true,
  });
});

it("profissional: o aviso da agenda abre a agenda dele naquele estabelecimento", () => {
  m.contextos = ["a", "b"].map((id) => ({
    key: `professional:professional:${id}`,
    kind: "professional",
    shopId: id,
    label: `Loja ${id}`,
    path: "/professional",
  }));
  abrir(linkParaATelaDaLoja("b", "agenda"));
  expect(m.ativar).toHaveBeenCalledWith("professional:professional:b");
  expect(m.navegar).toHaveBeenCalledWith({ to: "/professional/agenda", replace: true });
});

it("link do painel sem dizer o estabelecimento: quem escolhe segue para a tela do link", () => {
  abrir("/escolher-contexto?tela=caixa");
  expect(m.navegar).not.toHaveBeenCalled();
  fireEvent.click(screen.getAllByText("Loja b")[0]!);
  expect(m.ativar).toHaveBeenCalledWith("admin:owner:b");
  expect(m.navegar).toHaveBeenCalledWith({ to: "/admin/caixa" });
});

it("endereço da agenda com dia e atendimento, sem sessão nem estabelecimento: os dois chegam à tela", () => {
  const { tela } = buscaDoEnderecoDoPainel("/admin/agenda", "?dia=2026-12-28&atendimento=abc-1");
  m.user = null;
  m.contextos = [];
  abrir(`/escolher-contexto?tela=${encodeURIComponent(tela!)}`);
  const volta = sanitizeInternalRedirect(m.navegar.mock.calls[0]![0].search.redirect);
  cleanup();
  m.navegar.mockClear();
  m.user = { id: "dona" };
  m.contextos = [LOJAS[0]!];
  abrir(volta!);
  expect(m.navegar).toHaveBeenCalledWith({
    to: "/admin/agenda",
    search: { dia: "2026-12-28", atendimento: "abc-1" },
    replace: true,
  });
});

it("link do painel com um estabelecimento só: abre a tela sem perguntar", () => {
  m.contextos = [LOJAS[0]!];
  abrir("/escolher-contexto?tela=caixa");
  expect(m.navegar).toHaveBeenCalledWith({ to: "/admin/caixa", replace: true });
});

it.each([
  "//evil.invalid",
  "../platform",
  "hoje/../../x",
  "https://evil.invalid",
  "hoje?x=//evil.invalid",
  "hoje#x",
  "%2e%2e/platform",
  "",
])("ATAQUE: a tela %j não vira destino", (tela) => {
  expect(lerBuscaDoContexto({ loja: "b", tela })).toEqual({});
});
