import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Seção "Acesso" da ficha do profissional: o estado aparece com TEXTO, dono e administrador convidam, reenviam e
 * revogam (revogar pergunta QUEM e o que a pessoa perde), e o gerente vê o estado sem as ações.
 */
const mocks = vi.hoisted(() => ({
  ler: vi.fn(),
  convidar: vi.fn(),
  reenviar: vi.fn(),
  revogar: vi.fn(),
  toast: { success: vi.fn(), error: vi.fn() },
}));

vi.mock("@tanstack/react-start", () => ({ useServerFn: (fn: unknown) => fn }));
vi.mock("sonner", () => ({ toast: mocks.toast }));
vi.mock("@/lib/loja/acesso-do-profissional.functions", () => ({
  situacaoDoAcessoDoProfissional: (...a: unknown[]) => mocks.ler(...a),
  convidarProfissional: (...a: unknown[]) => mocks.convidar(...a),
  reenviarConviteDoProfissional: (...a: unknown[]) => mocks.reenviar(...a),
  revogarAcessoDoProfissional: (...a: unknown[]) => mocks.revogar(...a),
}));

import { AcessoDoProfissional } from "@/components/admin/acesso-do-profissional";

const LOJA = "loja-a";

/** a pergunta do ConfirmarAcao (no lugar do confirm() do navegador) e o botão dela */
async function dialogo() {
  return screen.findByRole("alertdialog");
}
async function confirmarNoDialogo(rotulo: string) {
  fireEvent.click(within(await dialogo()).getByRole("button", { name: rotulo }));
}
function abrir(professionalId: string | null = "p1", onMudou = vi.fn()) {
  const cliente = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={cliente}>
      <AcessoDoProfissional
        shopId={LOJA}
        professionalId={professionalId}
        professionalName="Ana"
        onMudou={onMudou}
      />
    </QueryClientProvider>,
  );
  return onMudou;
}

beforeEach(() => {
  mocks.ler.mockReset().mockResolvedValue({ estado: "sem-acesso", email: null, podeAgir: true });
  mocks.convidar.mockReset().mockResolvedValue({ ok: true, estado: "convite-enviado" });
  mocks.reenviar.mockReset().mockResolvedValue({ ok: true });
  mocks.revogar.mockReset().mockResolvedValue({ ok: true, removeuDaEmpresa: true });
  mocks.toast.success.mockReset();
  mocks.toast.error.mockReset();
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("Seção Acesso da ficha do profissional", () => {
  it("convite cancelado na pergunta de conferência: nada é enviado", async () => {
    abrir();
    fireEvent.change(await screen.findByLabelText("E-mail do profissional"), {
      target: { value: "errado@loja.com" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Convidar para acessar" }));
    fireEvent.click(within(await dialogo()).getByRole("button", { name: "Cancelar" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(mocks.convidar).not.toHaveBeenCalled();
  });

  it("ficha ainda não salva: manda salvar primeiro, sem consultar o servidor", () => {
    abrir(null);
    expect(screen.getByText(/Salve o profissional primeiro/)).toBeInTheDocument();
    expect(mocks.ler).not.toHaveBeenCalled();
  });

  it("sem acesso: o estado em texto e o campo de e-mail; convidar manda o e-mail digitado", async () => {
    const onMudou = abrir();
    expect(await screen.findByText("Sem acesso ao painel")).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("E-mail do profissional"), {
      target: { value: "ana@loja.com" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Convidar para acessar" }));
    // o endereço digitado vai na pergunta: errar o e-mail de quem já tem conta daria acesso a um estranho
    expect(await dialogo()).toHaveTextContent("ana@loja.com");
    expect(mocks.convidar).not.toHaveBeenCalled();
    await confirmarNoDialogo("Convidar");
    await waitFor(() => expect(mocks.convidar).toHaveBeenCalledTimes(1));
    expect(mocks.convidar.mock.calls[0]![0]).toEqual({
      data: { shopId: LOJA, professionalId: "p1", email: "ana@loja.com" },
    });
    await waitFor(() => expect(onMudou).toHaveBeenCalled());
    expect(mocks.toast.success).toHaveBeenCalled();
  });

  it("convite que falha: o e-mail digitado fica no campo e o erro aparece", async () => {
    mocks.convidar.mockRejectedValue(
      new Error("Esta conta já está ligada a outro profissional desta empresa."),
    );
    abrir();
    const campo = await screen.findByLabelText("E-mail do profissional");
    fireEvent.change(campo, { target: { value: "ana@loja.com" } });
    fireEvent.click(screen.getByRole("button", { name: "Convidar para acessar" }));
    await confirmarNoDialogo("Convidar");
    // o erro fica DENTRO da pergunta (que continua aberta) e o e-mail digitado fica no campo
    expect(
      await within(await dialogo()).findByText(/já está ligada a outro profissional/),
    ).toBeInTheDocument();
    expect((campo as HTMLInputElement).value).toBe("ana@loja.com");
  });

  it("revogar de quem continua na equipe com outro papel: o aviso diz que o papel ficou", async () => {
    mocks.ler.mockResolvedValue({ estado: "com-acesso", email: "ana@loja.com", podeAgir: true });
    mocks.revogar.mockResolvedValue({ ok: true, removeuDaEmpresa: false });
    abrir();
    fireEvent.click(await screen.findByRole("button", { name: "Revogar acesso" }));
    await confirmarNoDialogo("Revogar acesso");
    await waitFor(() =>
      expect(mocks.toast.success).toHaveBeenCalledWith(
        expect.stringContaining("continua na equipe com o papel que já tinha"),
      ),
    );
  });

  it("convite enviado: estado em texto, conta, reenviar e revogar", async () => {
    mocks.ler.mockResolvedValue({
      estado: "convite-enviado",
      email: "ana@loja.com",
      podeAgir: true,
    });
    abrir();
    expect(
      await screen.findByText("Convite enviado, aguardando a pessoa aceitar"),
    ).toBeInTheDocument();
    expect(screen.getByText("ana@loja.com")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Reenviar convite" }));
    await waitFor(() => expect(mocks.reenviar).toHaveBeenCalledTimes(1));
  });

  it("convite pendente: cancelar diz que o link deixa de valer, sem falar em agenda", async () => {
    mocks.ler.mockResolvedValue({
      estado: "convite-vencido",
      email: "ana@loja.com",
      podeAgir: true,
    });
    mocks.revogar.mockResolvedValue({ ok: true, removeuDaEmpresa: false, eraConvite: true });
    abrir();
    expect(await screen.findByText("Convite vencido sem resposta")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Cancelar convite" }));
    expect(await dialogo()).toHaveTextContent("O link que a pessoa recebeu deixa de valer.");
    await confirmarNoDialogo("Cancelar convite");
    await waitFor(() => expect(mocks.toast.success).toHaveBeenCalledWith("Convite cancelado."));
  });

  it("reenvio barrado pelo limite: diz quantos segundos esperar", async () => {
    mocks.ler.mockResolvedValue({
      estado: "convite-enviado",
      email: "ana@loja.com",
      podeAgir: true,
    });
    mocks.reenviar.mockRejectedValue(new Error("rate_limited:42"));
    abrir();
    fireEvent.click(await screen.findByRole("button", { name: "Reenviar convite" }));
    await waitFor(() =>
      expect(mocks.toast.error).toHaveBeenCalledWith(
        "Aguarde 42 segundos para reenviar o convite.",
      ),
    );
  });

  it("revogar pergunta QUEM e o que a pessoa perde; cancelando, nada é feito", async () => {
    mocks.ler.mockResolvedValue({ estado: "com-acesso", email: "ana@loja.com", podeAgir: true });
    abrir();
    expect(await screen.findByText("Com acesso ao painel")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Reenviar convite" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Revogar acesso" }));
    const d = await dialogo();
    expect(d).toHaveTextContent("Ana");
    expect(d).toHaveTextContent("ana@loja.com");
    expect(d).toHaveTextContent("deixa de ver a agenda deste profissional");
    expect(d).toHaveTextContent("continua com esse papel");
    fireEvent.click(within(d).getByRole("button", { name: "Cancelar" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(mocks.revogar).not.toHaveBeenCalled();
  });

  it("revogar confirmado chama o servidor", async () => {
    mocks.ler.mockResolvedValue({ estado: "com-acesso", email: "ana@loja.com", podeAgir: true });
    abrir();
    fireEvent.click(await screen.findByRole("button", { name: "Revogar acesso" }));
    await confirmarNoDialogo("Revogar acesso");
    await waitFor(() => expect(mocks.revogar).toHaveBeenCalledTimes(1));
    expect(mocks.revogar.mock.calls[0]![0]).toEqual({
      data: { shopId: LOJA, professionalId: "p1" },
    });
  });

  it("revogar com erro do servidor: a pergunta continua aberta com a frase do erro", async () => {
    mocks.ler.mockResolvedValue({ estado: "com-acesso", email: "ana@loja.com", podeAgir: true });
    mocks.revogar.mockRejectedValue(new Error("Não foi possível revogar o acesso."));
    abrir();
    fireEvent.click(await screen.findByRole("button", { name: "Revogar acesso" }));
    await confirmarNoDialogo("Revogar acesso");
    expect(
      await within(await dialogo()).findByText(/Não foi possível revogar o acesso/),
    ).toBeInTheDocument();
  });

  it("gerente: vê o estado em texto, sem e-mail e sem nenhuma ação", async () => {
    mocks.ler.mockResolvedValue({ estado: "com-acesso", email: null, podeAgir: false });
    abrir();
    expect(await screen.findByText("Com acesso ao painel")).toBeInTheDocument();
    expect(screen.getByText(/Só o dono ou um administrador/)).toBeInTheDocument();
    expect(screen.queryByRole("button")).toBeNull();
    expect(screen.queryByLabelText("E-mail do profissional")).toBeNull();
  });

  it("leitura que falha: erro com Tentar de novo, nunca 'sem acesso'", async () => {
    mocks.ler.mockRejectedValue(new Error("rede"));
    abrir();
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Não foi possível conferir o acesso",
    );
    expect(screen.queryByText("Sem acesso ao painel")).toBeNull();
    expect(screen.getByRole("button", { name: "Tentar de novo" })).toBeInTheDocument();
  });
});
