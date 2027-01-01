/**
 * "Lembretes dos seus horários" (R62, F5): mostra o que está salvo, grava uma vez por toque, não finge sucesso
 * quando o banco recusa, avisa quando os três ficam em "Nunca" e dá para tentar de novo quando não carrega.
 */
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({ ler: vi.fn(), definir: vi.fn(), sucesso: vi.fn(), erro: vi.fn() }));
vi.mock("@/lib/cliente/canais-de-aviso", async (orig) => ({
  ...(await orig<typeof import("@/lib/cliente/canais-de-aviso")>()),
  lerCanaisDeAviso: () => api.ler(),
  definirCanalDeAviso: (...a: unknown[]) => api.definir(...a),
}));
vi.mock("sonner", () => ({ toast: { success: api.sucesso, error: api.erro } }));

const { CartaoLembretes } = await import("@/components/conta/cartao-lembretes");

const padrao = { whatsapp: "padrao", push: "padrao", email: "padrao" } as const;

beforeEach(() => {
  api.ler.mockReset().mockResolvedValue({ ok: true, canais: padrao });
  api.definir.mockReset();
  api.sucesso.mockReset();
  api.erro.mockReset();
});
afterEach(cleanup);

const grupo = async (nome: string) => within(await screen.findByRole("group", { name: nome }));

describe("cartão de lembretes", () => {
  it("mostra os três canais com o que está salvo e o que o padrão faz", async () => {
    api.ler.mockResolvedValue({ ok: true, canais: { ...padrao, email: "nunca" } });
    render(<CartaoLembretes />);
    const email = await grupo("E-mail");
    expect((email.getByRole("radio", { name: "Nunca" }) as HTMLInputElement).checked).toBe(true);
    const zap = await grupo("WhatsApp");
    expect((zap.getByRole("radio", { name: "Padrão" }) as HTMLInputElement).checked).toBe(true);
    expect(screen.getByText(/só quando o WhatsApp não puder entregar/)).toBeTruthy();
  });

  it("grava o canal escolhido e mostra o que o banco confirmou", async () => {
    api.definir.mockResolvedValue({ ok: true, canais: { ...padrao, push: "sempre" } });
    render(<CartaoLembretes />);
    const push = await grupo("Aviso no celular ou computador");
    fireEvent.click(push.getByRole("radio", { name: "Sempre" }));
    await waitFor(() => expect(api.sucesso).toHaveBeenCalledTimes(1));
    expect(api.definir).toHaveBeenCalledWith("push", "sempre");
    expect((push.getByRole("radio", { name: "Sempre" }) as HTMLInputElement).checked).toBe(true);
  });

  it("banco recusou: nada de sucesso falso, a tela segue com o que estava salvo", async () => {
    api.definir.mockResolvedValue({ ok: false });
    render(<CartaoLembretes />);
    const email = await grupo("E-mail");
    fireEvent.click(email.getByRole("radio", { name: "Nunca" }));
    await waitFor(() => expect(api.erro).toHaveBeenCalledTimes(1));
    expect(api.sucesso).not.toHaveBeenCalled();
    expect((email.getByRole("radio", { name: "Padrão" }) as HTMLInputElement).checked).toBe(true);
  });

  it("um segundo toque antes da resposta não vira outra gravação", async () => {
    let liberar: (v: unknown) => void = () => {};
    api.definir.mockReturnValue(new Promise((r) => (liberar = r)));
    render(<CartaoLembretes />);
    const email = await grupo("E-mail");
    fireEvent.click(email.getByRole("radio", { name: "Nunca" }));
    fireEvent.click(email.getByRole("radio", { name: "Sempre" }));
    expect(api.definir).toHaveBeenCalledTimes(1);
    liberar({ ok: true, canais: { ...padrao, email: "nunca" } });
    await waitFor(() => expect(api.sucesso).toHaveBeenCalled());
  });

  it("os três em 'Nunca': avisa que não vai receber lembrete nenhum", async () => {
    api.ler.mockResolvedValue({
      ok: true,
      canais: { whatsapp: "nunca", push: "nunca", email: "nunca" },
    });
    render(<CartaoLembretes />);
    expect(await screen.findByText(/não vai receber lembrete nenhum/)).toBeTruthy();
  });

  it("não carregou: diz e dá para tentar de novo, sem mostrar escolha inventada", async () => {
    api.ler
      .mockResolvedValueOnce({ ok: false })
      .mockResolvedValueOnce({ ok: true, canais: padrao });
    render(<CartaoLembretes />);
    expect(await screen.findByRole("alert")).toHaveTextContent("Não foi possível carregar");
    expect(screen.queryByRole("radio")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Tentar de novo" }));
    expect(await screen.findByRole("group", { name: "WhatsApp" })).toBeTruthy();
  });
});
