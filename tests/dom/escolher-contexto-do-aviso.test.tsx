// O link dos e-mails da gestão (/escolher-contexto?loja=...&tela=hoje): leva ao Hoje do estabelecimento certo, com ou sem sessão.
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { sanitizeInternalRedirect } from "@/lib/conta/safe-redirect";
import { lerBuscaDoContexto, linkParaATelaDaLoja } from "@/lib/loja/link-para-a-tela";

type Contexto = { key: string; kind: string; shopId?: string; label: string; path: string };
const m = vi.hoisted(() => ({
  navegar: vi.fn(),
  ativar: vi.fn(),
  busca: {} as Record<string, unknown>,
  user: null as { id: string } | null,
  contextos: [] as unknown[],
}));
vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => (o: object) => ({ ...o, options: o, useSearch: () => m.busca }),
  useNavigate: () => m.navegar,
}));
vi.mock("@/hooks/use-auth", () => ({ useAuth: () => ({ user: m.user, loading: false }) }));
vi.mock("@/hooks/use-contexts", () => ({
  useUserContexts: () => ({ contexts: m.contextos, setActive: m.ativar, loading: false }),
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

it("quem não é da equipe do estabelecimento escolhe como sempre", () => {
  abrir(linkParaATelaDaLoja("de-outra-pessoa", "hoje"));
  expect(m.ativar).not.toHaveBeenCalled();
  expect(m.navegar).not.toHaveBeenCalled();
  expect(screen.getAllByText("Loja a").length).toBeGreaterThan(0);
});

it.each(["//evil.invalid", "../platform", "hoje/../../x", "https://evil.invalid", ""])(
  "ATAQUE: a tela %j não vira destino",
  (tela) => {
    expect(lerBuscaDoContexto({ loja: "b", tela })).toEqual({});
  },
);
