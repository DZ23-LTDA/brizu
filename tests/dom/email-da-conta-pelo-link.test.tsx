import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ComponentType, ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/** "Continuar por aqui" do primeiro e-mail: vale para a conta de quem abriu, e só com o toque da pessoa. */
const m = vi.hoisted(() => ({
  user: null as unknown,
  semSessao: false,
  pedir: vi.fn(),
  confirmar: vi.fn(),
  navegar: vi.fn(),
}));
vi.mock("@/hooks/use-auth", () => ({
  useAuth: () => {
    if (m.semSessao) throw new Error("Supabase configuration missing");
    return { user: m.user, loading: false };
  },
}));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: { auth: { signOut: async () => ({ error: null }) } },
}));
vi.mock("@tanstack/react-start", () => ({ useServerFn: (fn: unknown) => fn }));
vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => (o: object) => o,
  useNavigate: () => m.navegar,
  Link: ({ to, children, ...p }: { to: string; children: ReactNode }) => (
    <a href={to} {...p}>
      {children}
    </a>
  ),
}));
vi.mock("@/lib/conta/email-da-conta.functions", () => ({
  pedirEmailDaConta: m.pedir,
  confirmarEmailDaConta: m.confirmar,
}));
vi.mock("@/lib/conta/senha-vazada", () => ({
  MENSAGEM_SENHA_VAZADA: "vazada",
  senhaVazada: async () => false,
}));
vi.mock("sonner", () => ({ toast: { success: vi.fn() } }));

import { Route } from "@/routes/auth/email-da-conta";

const DO_WHATSAPP = {
  email: "wa_5511977770001@dz23.local",
  email_confirmed_at: "2026-01-01T00:00:00Z",
};
const token = (vence = Math.floor(Date.now() / 1000) + 3600) =>
  `${Buffer.from(
    JSON.stringify({
      email: "ana@exemplo.test",
      vence,
      id: "11111111-1111-4111-8111-111111111111",
    }),
  ).toString("base64url")}.assinatura`;
function abrir(fragmento: string) {
  window.history.replaceState(null, "", `/auth/email-da-conta#${fragmento}`);
  const Tela = (Route as unknown as { component: ComponentType }).component;
  render(<Tela />);
}

beforeEach(() => {
  vi.clearAllMocks();
  m.user = DO_WHATSAPP;
  m.semSessao = false;
  m.confirmar.mockResolvedValue({ ok: true });
});
afterEach(cleanup);

describe("primeiro e-mail pelo link", () => {
  it("abrir não confirma nada, e o link sai da barra; com a senha e o toque, termina sem código", async () => {
    const t = token();
    abrir(t);
    expect(await screen.findByText("ana@exemplo.test")).toBeTruthy();
    await waitFor(() => expect(window.location.hash).toBe(""));
    expect(m.confirmar).not.toHaveBeenCalled();
    expect(screen.queryByLabelText("Código de 6 números")).toBeNull();
    fireEvent.change(screen.getByLabelText("Senha nova"), { target: { value: "uma-senha-1" } });
    fireEvent.click(screen.getByRole("button", { name: "Guardar" }));
    await waitFor(() => expect(m.navegar).toHaveBeenCalled());
    expect(m.confirmar.mock.calls[0]![0].data).toMatchObject({
      prova: { link: t },
      senha: "uma-senha-1",
    });
    expect(m.pedir).not.toHaveBeenCalled();
  });

  it("ataque: a dona da caixa já tem conta e abre o e-mail pedido por outra pessoa: nada a confirmar", async () => {
    m.user = { ...DO_WHATSAPP, email: "ana@exemplo.test" };
    abrir(token());
    expect(await screen.findByText("Esta conta já tem e-mail")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Guardar" })).toBeNull();
  });

  it.each([
    ["sem entrar", () => (m.user = null), () => token(), "Entre primeiro na sua conta"],
    ["vencido", () => {}, () => token(1), "Este link não vale mais"],
    ["incompleto", () => {}, () => "abc", "Este link não vale mais"],
    ["sem nada", () => {}, () => "", "Este link não vale mais"],
  ])("%s: diz o que fazer", async (_nome, preparar, fragmento, titulo) => {
    preparar();
    abrir(fragmento());
    expect(await screen.findByText(titulo)).toBeTruthy();
  });

  it.each([
    ["vencido", () => token(1)],
    ["incompleto", () => "abc"],
    ["sem nada", () => ""],
  ])("%s: o aviso não depende da sessão, que pode nem estar no ar", async (_nome, fragmento) => {
    m.semSessao = true;
    abrir(fragmento());
    expect(
      await screen.findByRole("heading", { level: 1, name: "Este link não vale mais" }),
    ).toBeTruthy();
  });

  it("link recusado pelo servidor: diz por quê e oferece outro código", async () => {
    m.confirmar.mockResolvedValue({ ok: false, mensagem: "recusado" });
    abrir(token());
    fireEvent.change(await screen.findByLabelText("Senha nova"), {
      target: { value: "uma-senha-1" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Guardar" }));
    expect((await screen.findByRole("alert")).textContent).toBe("recusado");
    expect(
      screen.getByRole("link", { name: "Pedir outro código no perfil" }).getAttribute("href"),
    ).toBe("/app/perfil");
  });
});
