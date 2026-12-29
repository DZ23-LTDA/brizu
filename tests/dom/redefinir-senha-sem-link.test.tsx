// /reset-password aberta com link vencido, usado ou sem link: em vez de um indicador girando
// para sempre, a tela avisa e oferece pedir outro link.
import { act, cleanup, render, screen } from "@testing-library/react";
import type { ComponentType, ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const auth = vi.hoisted(() => ({
  sessao: null as unknown,
  falha: false,
  semConfig: false,
  evento: undefined as ((e: string) => void) | undefined,
  cancelou: 0,
}));

vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => (opcoes: object) => ({ options: opcoes, useSearch: () => ({}) }),
  useNavigate: () => () => {},
  Link: ({ children, to }: { children: ReactNode; to: string }) => <a href={to}>{children}</a>,
}));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    auth: {
      getSession: () =>
        auth.falha
          ? Promise.reject(new Error("sem rede"))
          : Promise.resolve({ data: { session: auth.sessao } }),
      onAuthStateChange: (ouvir: (e: string) => void) => {
        if (auth.semConfig) throw new Error("Supabase configuration missing");
        auth.evento = ouvir;
        return { data: { subscription: { unsubscribe: () => (auth.cancelou += 1) } } };
      },
    },
  },
}));
vi.mock("@/components/conta/faixa-de-resgate", () => ({ FaixaDeResgate: () => null }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

const { Route } = await import("@/routes/reset-password");
const Pagina = (Route as unknown as { options: { component: ComponentType } }).options.component;

const giro = () => document.querySelector(".animate-spin");

beforeEach(() => {
  vi.useFakeTimers();
  auth.sessao = null;
  auth.falha = false;
  auth.semConfig = false;
  auth.evento = undefined;
  auth.cancelou = 0;
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

async function abrir() {
  render(<Pagina />);
  await act(async () => {});
}

describe("redefinir senha sem link válido", () => {
  it("espera 5 s e então avisa, com o caminho para pedir outro", async () => {
    await abrir();
    act(() => vi.advanceTimersByTime(4999));
    expect(giro()).not.toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();

    act(() => vi.advanceTimersByTime(1));
    expect(giro()).toBeNull();
    expect(screen.getByRole("alert")).toHaveTextContent("Não conseguimos confirmar este link");
    expect(screen.getByRole("link", { name: "Pedir um novo link" })).toHaveAttribute(
      "href",
      "/login",
    );
    // continua ouvindo: só para quando a tela sai
    expect(auth.cancelou).toBe(0);
    cleanup();
    expect(auth.cancelou).toBe(1);
  });

  it("rede lenta: o link válido que chega depois do aviso ainda abre o formulário", async () => {
    await abrir();
    act(() => vi.advanceTimersByTime(5000));
    expect(screen.getByRole("alert")).toBeTruthy();

    act(() => auth.evento?.("PASSWORD_RECOVERY"));
    expect(screen.getByLabelText("Nova senha")).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("se nem a sessão pode ser lida, avisa em vez de girar, e o evento ainda abre o formulário", async () => {
    auth.falha = true;
    await abrir();
    act(() => vi.advanceTimersByTime(5000));

    expect(giro()).toBeNull();
    expect(screen.getByRole("alert")).toBeTruthy();
    act(() => auth.evento?.("PASSWORD_RECOVERY"));
    expect(screen.getByLabelText("Nova senha")).toBeTruthy();
  });

  it("cliente sem configuração: a tela não cai, avisa na hora e oferece pedir outro link", async () => {
    auth.semConfig = true;
    await abrir();

    expect(giro()).toBeNull();
    expect(screen.getByRole("alert")).toHaveTextContent("Não conseguimos confirmar este link");
    expect(screen.getByRole("link", { name: "Pedir um novo link" })).toBeTruthy();
  });
});
