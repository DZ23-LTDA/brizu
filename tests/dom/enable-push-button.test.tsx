import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

/*
 * O botão de notificações só aparece quando o push funciona de verdade:
 * Push API + service worker registrado + VAPID configurado no servidor.
 */
const mocks = vi.hoisted(() => ({
  disponivel: false,
  chaveAtual: true,
  plataforma: "web",
  nativoRegistrado: false,
  nativoDisponivel: false,
  registrarNativo: vi.fn(),
  pendentes: [] as string[],
  info: vi.fn(),
  desabilitar: vi.fn(),
  habilitar: vi.fn(),
}));

vi.mock("@/lib/infra/push-client", () => ({
  enablePush: (...a: unknown[]) => mocks.habilitar(...a),
  disablePush: (...a: unknown[]) => mocks.desabilitar(...a),
  isPushSupported: () => true,
  pushDisponivel: async () => mocks.disponivel,
  pushNativoDisponivel: async () => mocks.nativoDisponivel,
  getPermission: () => "default",
  inscricaoComChaveAtual: async () => mocks.chaveAtual,
}));
vi.mock("@/lib/conta/secure-storage", () => ({ platform: async () => mocks.plataforma }));
vi.mock("@/lib/mobile/native-push", () => ({
  pushNativoRegistrado: () => mocks.nativoRegistrado,
  registrarPushNativo: (...a: unknown[]) => mocks.registrarNativo(...a),
  concluirRemocoesNativasPendentes: async (sessao: string) => void mocks.pendentes.push(sessao),
}));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    auth: {
      getSession: async () => ({
        data: { session: { access_token: "sessao-u1", user: { id: "u1" } } },
      }),
    },
  },
}));
vi.mock("@/hooks/use-auth", () => ({ useAuth: () => ({ user: { id: "u1" }, loading: false }) }));
vi.mock("sonner", () => ({
  toast: { success: vi.fn(), error: vi.fn(), info: (...a: unknown[]) => mocks.info(...a) },
}));

const { EnablePushButton } = await import("@/components/push/enable-push-button");

describe("botão de notificações (PWA)", () => {
  beforeEach(() => {
    mocks.disponivel = false;
    mocks.chaveAtual = true;
    mocks.plataforma = "web";
    mocks.nativoRegistrado = false;
    mocks.nativoDisponivel = false;
    mocks.registrarNativo.mockReset();
    mocks.pendentes.length = 0;
    mocks.info.mockReset();
    mocks.habilitar.mockReset().mockResolvedValue({ ok: true, endpoint: "e" });
    mocks.desabilitar.mockReset().mockResolvedValue({ ok: true });
  });

  it("sem service worker ou sem VAPID no servidor: o botão não aparece", async () => {
    const { container } = render(<EnablePushButton />);
    await new Promise((r) => setTimeout(r, 20));
    expect(container.querySelector("button")).toBeNull();
  });

  it("com push disponível: o botão aparece", async () => {
    mocks.disponivel = true;
    render(<EnablePushButton />);
    await waitFor(() => expect(screen.getByRole("button")).toBeInTheDocument());
  });

  it("inscrição feita com chave antiga conta como desativada: o clique REFAZ, não remove", async () => {
    mocks.disponivel = true;
    mocks.chaveAtual = false;
    render(<EnablePushButton />);
    const botao = await screen.findByRole("button");
    await waitFor(() => expect(botao.textContent).toMatch(/Ativar notificações/));
    fireEvent.click(botao);
    await waitFor(() => expect(mocks.habilitar).toHaveBeenCalled());
    expect(mocks.desabilitar).not.toHaveBeenCalled();
  });

  it("inscrição com a chave atual conta como ativa: o clique desativa", async () => {
    mocks.disponivel = true;
    mocks.chaveAtual = true;
    render(<EnablePushButton />);
    const botao = await screen.findByRole("button");
    await waitFor(() => expect(botao.textContent).toMatch(/Notificações ativas/));
    fireEvent.click(botao);
    await waitFor(() => expect(mocks.desabilitar).toHaveBeenCalled());
    expect(mocks.habilitar).not.toHaveBeenCalled();
  });

  it("app nativo com o servidor SEM push nativo: o botão não aparece (não anuncia avisos que não chegariam)", async () => {
    mocks.plataforma = "android";
    mocks.nativoDisponivel = false;
    const { container } = render(
      <EnablePushButton shopId="11111111-1111-4111-8111-111111111111" />,
    );
    await new Promise((r) => setTimeout(r, 20));
    expect(container.querySelector("button")).toBeNull();
    expect(mocks.registrarNativo).not.toHaveBeenCalled();
    // mesmo escondido, conclui as desativações guardadas de um logout sem rede
    expect(mocks.pendentes).toEqual(["sessao-u1"]);
  });

  it("app nativo já registrado: mostra ativo e o clique só explica como desligar (não registra de novo)", async () => {
    mocks.nativoDisponivel = true;
    mocks.plataforma = "android";
    mocks.nativoRegistrado = true;
    render(<EnablePushButton shopId="11111111-1111-4111-8111-111111111111" />);
    const botao = await screen.findByRole("button");
    await waitFor(() => expect(botao.textContent).toMatch(/Notificações ativas/));
    fireEvent.click(botao);
    await waitFor(() => expect(mocks.info).toHaveBeenCalled());
    expect(mocks.registrarNativo).not.toHaveBeenCalled();
    // ao abrir, conclui as desativações guardadas de um logout sem rede
    expect(mocks.pendentes).toEqual(["sessao-u1"]);
  });

  it("ativação que trava: depois do prazo o botão sai do carregamento e mostra erro", async () => {
    mocks.disponivel = true;
    mocks.chaveAtual = false;
    mocks.habilitar.mockReturnValue(new Promise(() => undefined));
    render(<EnablePushButton />);
    const botao = await screen.findByRole("button");
    await waitFor(() => expect(botao.textContent).toMatch(/Ativar notificações/));
    vi.useFakeTimers();
    try {
      fireEvent.click(botao);
      await vi.advanceTimersByTimeAsync(30_001);
    } finally {
      vi.useRealTimers();
    }
    await waitFor(() => expect((botao as HTMLButtonElement).disabled).toBe(false));
    // não diz "falhou" (a operação pode concluir depois): avisa que está demorando
    expect(mocks.info).toHaveBeenCalledWith(expect.stringMatching(/demorando/));
  });

  it("depois do prazo, um segundo clique NÃO começa outra operação por cima da que ainda roda", async () => {
    mocks.disponivel = true;
    mocks.chaveAtual = false;
    mocks.habilitar.mockReturnValue(new Promise(() => undefined));
    render(<EnablePushButton />);
    const botao = await screen.findByRole("button");
    await waitFor(() => expect(botao.textContent).toMatch(/Ativar notificações/));
    vi.useFakeTimers();
    try {
      fireEvent.click(botao);
      await vi.advanceTimersByTimeAsync(30_001);
    } finally {
      vi.useRealTimers();
    }
    await waitFor(() => expect((botao as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(botao);
    await waitFor(() =>
      expect(mocks.info).toHaveBeenCalledWith(expect.stringMatching(/ainda está terminando/)),
    );
    expect(mocks.habilitar).toHaveBeenCalledTimes(1);
  });

  it("operação que nunca termina: depois de mais 90 s o botão volta a aceitar o clique", async () => {
    mocks.disponivel = true;
    mocks.chaveAtual = false;
    mocks.habilitar.mockReturnValue(new Promise(() => undefined));
    render(<EnablePushButton />);
    const botao = await screen.findByRole("button");
    await waitFor(() => expect(botao.textContent).toMatch(/Ativar notificações/));
    vi.useFakeTimers();
    try {
      fireEvent.click(botao);
      await vi.advanceTimersByTimeAsync(30_001);
      await vi.advanceTimersByTimeAsync(90_001);
    } finally {
      vi.useRealTimers();
    }
    fireEvent.click(botao);
    await waitFor(() => expect(mocks.habilitar).toHaveBeenCalledTimes(2));
  });
});
