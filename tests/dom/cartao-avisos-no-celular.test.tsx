/**
 * "Avisos neste aparelho" na conta do cliente (R62, F3): nada pedido antes do toque; cada motivo de não
 * funcionar tem texto e caminho; sem push no servidor ou no app nativo, o cartão não aparece.
 */
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const estado = vi.hoisted(() => ({
  plataforma: "web",
  ios: false,
  instalado: false,
  suporte: true,
  permissao: "default" as NotificationPermission,
  disponivel: true as boolean | null,
  servidor: true as boolean | null,
  ativar: vi.fn(),
}));

vi.mock("@/lib/conta/secure-storage", () => ({ platform: async () => estado.plataforma }));
vi.mock("@/lib/infra/pwa-install", () => ({
  ehIos: () => estado.ios,
  estaInstalado: () => estado.instalado,
}));
vi.mock("@/lib/infra/push-client", () => ({
  isPushSupported: () => estado.suporte,
  getPermission: () => estado.permissao,
  pushDisponivel: async () => estado.disponivel,
  pushNoServidor: async () => estado.servidor,
  pushNativoDisponivel: async () => false,
  inscricaoComChaveAtual: async () => false,
  enablePush: (...a: unknown[]) => estado.ativar(...a),
  disablePush: vi.fn(),
}));
vi.mock("@/hooks/use-auth", () => ({ useAuth: () => ({ user: { id: "u1" } }) }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() } }));

const { CartaoAvisosNoCelular } = await import("@/components/conta/cartao-avisos-no-celular");

const TITULO = "Avisos neste aparelho";

beforeEach(() => {
  estado.plataforma = "web";
  estado.ios = false;
  estado.instalado = false;
  estado.suporte = true;
  estado.permissao = "default";
  estado.disponivel = true;
  estado.servidor = true;
  estado.ativar.mockReset();
  estado.ativar.mockResolvedValue({ ok: true, endpoint: "e" });
});
afterEach(cleanup);

async function assentar() {
  await waitFor(() => Promise.resolve());
  await new Promise((r) => setTimeout(r, 0));
}

describe("quando dá para ativar", () => {
  it("mostra o botão com texto e só pede ao navegador depois do toque", async () => {
    render(<CartaoAvisosNoCelular />);
    const botao = await screen.findByRole("button", { name: "Ativar notificações" });
    expect(botao.textContent).toContain("Ativar notificações");
    expect(estado.ativar).not.toHaveBeenCalled();
    fireEvent.click(botao);
    await waitFor(() => expect(estado.ativar).toHaveBeenCalledTimes(1));
  });
});

describe("quando não dá, diz por quê", () => {
  it("iPhone sem instalar: explica a tela de início (mesmo sem a API do navegador)", async () => {
    estado.ios = true;
    estado.suporte = false;
    render(<CartaoAvisosNoCelular />);
    expect(await screen.findByRole("note")).toHaveTextContent("Adicionar à Tela de Início");
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("iPhone com o app instalado: oferece o botão", async () => {
    estado.ios = true;
    estado.instalado = true;
    render(<CartaoAvisosNoCelular />);
    expect(await screen.findByRole("button", { name: "Ativar notificações" })).toBeTruthy();
  });

  it("navegador sem push", async () => {
    estado.suporte = false;
    render(<CartaoAvisosNoCelular />);
    expect(await screen.findByRole("note")).toHaveTextContent("Este navegador não recebe avisos");
  });

  it("permissão recusada: caminho para liberar, e volta sozinho ao liberar", async () => {
    estado.permissao = "denied";
    render(<CartaoAvisosNoCelular />);
    expect(await screen.findByRole("note")).toHaveTextContent("Os avisos estão bloqueados");
    estado.permissao = "default";
    fireEvent.focus(window);
    expect(await screen.findByRole("button", { name: "Ativar notificações" })).toBeTruthy();
  });
});

describe("depois do toque", () => {
  it("recusou o pedido: o cartão passa a explicar como liberar", async () => {
    estado.ativar.mockImplementation(async () => {
      estado.permissao = "denied";
      return { ok: false, error: "denied" };
    });
    render(<CartaoAvisosNoCelular />);
    fireEvent.click(await screen.findByRole("button", { name: "Ativar notificações" }));
    expect(await screen.findByRole("note")).toHaveTextContent("Os avisos estão bloqueados");
  });

  it("bloqueado no iPhone instalado: o caminho é pelos Ajustes, sem falar em cadeado", async () => {
    estado.ios = true;
    estado.instalado = true;
    estado.permissao = "denied";
    render(<CartaoAvisosNoCelular />);
    const nota = await screen.findByRole("note");
    expect(nota).toHaveTextContent("Ajustes do aparelho");
    expect(nota.textContent).not.toContain("cadeado");
  });
});

describe("quando não há o que oferecer, o cartão não aparece", () => {
  it.each([
    ["servidor sem push", () => (estado.servidor = false)],
    ["servidor sem resposta", () => (estado.servidor = null)],
    ["sem service worker ativo", () => (estado.disponivel = false)],
    [
      "servidor sem push num iPhone sem instalar (nada de instrução inútil)",
      () => {
        estado.ios = true;
        estado.suporte = false;
        estado.servidor = false;
      },
    ],
    ["app nativo", () => (estado.plataforma = "android")],
  ])("%s", async (_nome, arranjar) => {
    arranjar();
    render(<CartaoAvisosNoCelular />);
    await assentar();
    expect(screen.queryByText(TITULO)).toBeNull();
  });
});
