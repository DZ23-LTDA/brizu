/**
 * Prévia de WhatsApp da Sofia: o botão "Confirmar envio" manda SÓ o nonce (com
 * a loja e a conversa); "Cancelar" queima o nonce; recusas do servidor viram
 * texto claro; depois de agir, os botões somem (sem segundo clique).
 */
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { UIMessage } from "ai";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  confirmar: vi.fn(),
  cancelar: vi.fn(),
}));

vi.mock("@tanstack/react-start", () => ({ useServerFn: (fn: unknown) => fn }));
vi.mock("@/lib/sofia/sofia-envio-whatsapp.functions", () => ({
  confirmarEnvioWhatsappSofia: mocks.confirmar,
  cancelarEnvioWhatsappSofia: mocks.cancelar,
}));

import { CartaoPreviaWhatsapp } from "@/components/sofia/previa-whatsapp";
import { previasDaConversa, previasDaMensagem } from "@/components/sofia/previa-whatsapp-dados";

const NONCE = "44444444-4444-4444-8444-444444444444";
const LOJA = "11111111-1111-4111-8111-111111111111";
const CONVERSA = "33333333-3333-4333-8333-333333333333";
const previa = {
  nonce: NONCE,
  to: "5511900000000",
  text: "Seu horário está confirmado!",
  expiresAt: "",
};

const cartao = (shopId: string | null = LOJA) =>
  render(<CartaoPreviaWhatsapp previa={previa} shopId={shopId} threadId={CONVERSA} />);

beforeEach(() => {
  mocks.confirmar.mockReset();
  mocks.cancelar.mockReset();
});
afterEach(cleanup);

describe("prévia de WhatsApp da Sofia", () => {
  it("mostra destino, texto e os dois botões", () => {
    cartao();
    expect(screen.getByText(/WhatsApp para 5511900000000/)).toBeTruthy();
    expect(screen.getByText("Seu horário está confirmado!")).toBeTruthy();
    expect(screen.getByRole("button", { name: /Confirmar envio/ })).toBeTruthy();
    expect(screen.getByRole("button", { name: /Cancelar/ })).toBeTruthy();
  });

  it("Confirmar envio manda só o nonce (com loja e conversa) e mostra enviado", async () => {
    mocks.confirmar.mockResolvedValue({ status: "sent", id: "wamid.1" });
    cartao();
    fireEvent.click(screen.getByRole("button", { name: /Confirmar envio/ }));
    await waitFor(() => expect(screen.getByRole("status").textContent).toBe("Mensagem enviada."));
    expect(mocks.confirmar).toHaveBeenCalledOnce();
    expect(mocks.confirmar).toHaveBeenCalledWith({
      data: { nonce: NONCE, shopId: LOJA, threadId: CONVERSA },
    });
    // sem segundo clique
    expect(screen.queryByRole("button", { name: /Confirmar envio/ })).toBeNull();
  });

  it("duplo clique rápido: uma chamada só", async () => {
    let soltar!: (v: unknown) => void;
    mocks.confirmar.mockReturnValue(new Promise((r) => (soltar = r)));
    cartao();
    const botao = screen.getByRole("button", { name: /Confirmar envio/ });
    fireEvent.click(botao);
    fireEvent.click(botao);
    soltar({ status: "sent" });
    await waitFor(() => expect(screen.getByRole("status")).toBeTruthy());
    expect(mocks.confirmar).toHaveBeenCalledOnce();
  });

  it("recusa do servidor (já usada) vira texto claro", async () => {
    mocks.confirmar.mockResolvedValue({ status: "not_sent", motivo: "ja_usada" });
    cartao();
    fireEvent.click(screen.getByRole("button", { name: /Confirmar envio/ }));
    await waitFor(() => expect(screen.getByRole("status").textContent).toMatch(/já foi usada/));
  });

  it("nada saiu: o cartão passa a usar o nonce NOVO e dá para tentar de novo", async () => {
    const NOVO = "55555555-5555-4555-8555-555555555555";
    mocks.confirmar
      .mockResolvedValueOnce({
        status: "retry",
        motivo: "whatsapp_evolution_provider_not_configured",
        nonce: NOVO,
        venceEm: "2099-01-01T00:00:00Z",
      })
      .mockResolvedValueOnce({ status: "sent", id: "wamid.2" });
    cartao();
    fireEvent.click(screen.getByRole("button", { name: /Confirmar envio/ }));
    await waitFor(() => expect(screen.getByRole("status").textContent).toMatch(/nada saiu/));
    fireEvent.click(screen.getByRole("button", { name: /Confirmar envio/ }));
    await waitFor(() => expect(screen.getByRole("status").textContent).toBe("Mensagem enviada."));
    expect(mocks.confirmar).toHaveBeenCalledTimes(2);
    expect(mocks.confirmar).toHaveBeenLastCalledWith({
      data: { nonce: NOVO, shopId: LOJA, threadId: CONVERSA },
    });
  });

  it("falha de rede: os botões voltam e dá para tentar de novo", async () => {
    mocks.confirmar
      .mockRejectedValueOnce(new Error("rede"))
      .mockResolvedValueOnce({ status: "sent", id: "wamid.3" });
    cartao();
    fireEvent.click(screen.getByRole("button", { name: /Confirmar envio/ }));
    await waitFor(() => expect(screen.getByRole("status").textContent).toMatch(/Tente de novo/));
    fireEvent.click(screen.getByRole("button", { name: /Confirmar envio/ }));
    await waitFor(() => expect(screen.getByRole("status").textContent).toBe("Mensagem enviada."));
  });

  it("substituto vencido: sem botões", async () => {
    mocks.confirmar.mockResolvedValueOnce({
      status: "retry",
      motivo: "substituida",
      nonce: "55555555-5555-4555-8555-555555555555",
      venceEm: "2020-01-01T00:00:00Z",
    });
    cartao();
    fireEvent.click(screen.getByRole("button", { name: /Confirmar envio/ }));
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: /Confirmar envio/ })).toBeNull(),
    );
  });

  it("Cancelar queima o nonce e não envia", async () => {
    mocks.cancelar.mockResolvedValue({ cancelada: true });
    cartao();
    fireEvent.click(screen.getByRole("button", { name: /Cancelar/ }));
    await waitFor(() => expect(screen.getByRole("status").textContent).toMatch(/Envio cancelado/));
    expect(mocks.cancelar).toHaveBeenCalledWith({
      data: { nonce: NONCE, shopId: LOJA, threadId: CONVERSA },
    });
    expect(mocks.confirmar).not.toHaveBeenCalled();
  });

  it("prévia vencida (histórico velho): sem botões, só o aviso", () => {
    render(
      <CartaoPreviaWhatsapp
        previa={{ ...previa, expiresAt: "2020-01-01T00:00:00Z" }}
        shopId={LOJA}
        threadId={CONVERSA}
      />,
    );
    expect(screen.queryByRole("button", { name: /Confirmar envio/ })).toBeNull();
    expect(screen.getByRole("status").textContent).toMatch(/venceu/);
  });

  it("cancelar recusado diz que pode ter sido usada, vencida ou de outra conversa", async () => {
    mocks.cancelar.mockResolvedValue({ cancelada: false });
    cartao();
    fireEvent.click(screen.getByRole("button", { name: /Cancelar/ }));
    await waitFor(() =>
      expect(screen.getByRole("status").textContent).toMatch(/não é desta conversa/),
    );
  });

  it("previasDaConversa: o mesmo nonce em duas mensagens vira um cartão só", () => {
    const saida = {
      status: "pending_confirmation",
      preview: { to: "5511900000000", text: "Oi" },
      confirmation: { nonce: NONCE, expires_at: "2099-01-01T00:00:00Z" },
    };
    const msg = (id: string) =>
      ({
        id,
        role: "assistant",
        parts: [
          {
            type: "tool-send_whatsapp_message",
            state: "output-available",
            toolCallId: id,
            input: {},
            output: saida,
          },
        ],
      }) as unknown as UIMessage;
    const mapa = previasDaConversa([msg("a1"), msg("a2")]);
    expect(mapa.get("a1")).toHaveLength(1);
    expect(mapa.has("a2")).toBe(false);
  });

  it("sem loja aberta, os botões ficam desligados", () => {
    cartao(null);
    expect(
      (screen.getByRole("button", { name: /Confirmar envio/ }) as HTMLButtonElement).disabled,
    ).toBe(true);
  });

  it("previasDaMensagem só pega a saída pronta da ferramenta (não um 'sim' em texto)", () => {
    const m = {
      id: "a1",
      role: "assistant",
      parts: [
        { type: "text", text: "sim, pode enviar" },
        {
          type: "tool-send_whatsapp_message",
          state: "output-available",
          toolCallId: "c1",
          input: {},
          output: {
            status: "pending_confirmation",
            preview: { to: "5511900000000", text: "Oi" },
            confirmation: { nonce: NONCE, expires_at: "2026-12-03T12:10:00Z" },
          },
        },
        {
          type: "tool-send_whatsapp_message",
          state: "input-available",
          toolCallId: "c2",
          input: {},
        },
      ],
    } as unknown as UIMessage;
    // a mesma prévia duas vezes (o banco reaproveita o nonce): um cartão só
    (m.parts as unknown[]).push((m.parts as unknown[])[1]);
    expect(previasDaMensagem(m)).toEqual([
      { nonce: NONCE, to: "5511900000000", text: "Oi", expiresAt: "2026-12-03T12:10:00Z" },
    ]);
  });
});
