/**
 * Prévia de agendar/cancelar/remarcar da Sofia: "Confirmar" manda SÓ o nonce
 * (com a loja e a conversa); "Descartar" queima o nonce; recusas viram texto
 * claro; prévia sem prazo ou vencida aparece sem botões; um cartão por nonce.
 */
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { UIMessage } from "ai";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ confirmar: vi.fn(), cancelar: vi.fn() }));

vi.mock("@tanstack/react-start", () => ({ useServerFn: (fn: unknown) => fn }));
vi.mock("@/lib/sofia/sofia-acao-agenda.functions", () => ({
  confirmarAcaoSofia: mocks.confirmar,
  cancelarAcaoSofiaFn: mocks.cancelar,
}));

import { CartaoPreviaAcao } from "@/components/sofia/previa-acao";
import { previasAcaoDaConversa } from "@/components/sofia/previa-acao-dados";

const NONCE = "44444444-4444-4444-8444-444444444444";
const LOJA = "11111111-1111-4111-8111-111111111111";
const CONVERSA = "33333333-3333-4333-8333-333333333333";
const previa = {
  nonce: NONCE,
  acao: "agendar" as const,
  resumo: {
    servico: "Corte",
    profissional: "Ana",
    cliente: "Bia",
    inicio: "2099-12-10T18:00:00Z",
    preco: 90,
  },
  expiresAt: "2099-01-01T00:00:00Z",
};
const cartao = (p = previa, shopId: string | null = LOJA, fuso = "America/Sao_Paulo") =>
  render(<CartaoPreviaAcao previa={p} shopId={shopId} fuso={fuso} threadId={CONVERSA} />);

beforeEach(() => {
  mocks.confirmar.mockReset();
  mocks.cancelar.mockReset();
});
afterEach(cleanup);

describe("prévia de ação da Sofia", () => {
  it("mostra o resumo e os dois botões", () => {
    cartao();
    expect(screen.getByText("Serviço: Corte")).toBeTruthy();
    expect(screen.getByText("Cliente: Bia")).toBeTruthy();
    expect(screen.getByRole("button", { name: /Confirmar/ })).toBeTruthy();
    // o descarte não se chama "Cancelar" (confundiria com cancelar o agendamento)
    expect(screen.getByRole("button", { name: /Descartar/ })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /^Cancelar$/ })).toBeNull();
  });

  it("quem confirma lê a hora da loja, em qualquer aparelho", () => {
    cartao(previa, LOJA, "America/Manaus");
    expect(screen.getByText("Quando: 10/12/2099, 14:00")).toBeTruthy();
    cleanup();
    cartao();
    expect(screen.getByText("Quando: 10/12/2099, 15:00")).toBeTruthy();
  });

  it("feito sem o desfecho gravado: avisa para não pedir de novo", async () => {
    mocks.confirmar.mockResolvedValue({
      status: "done",
      acao: "agendar",
      ok: true,
      error: null,
      registro_falhou: true,
    });
    cartao();
    fireEvent.click(screen.getByRole("button", { name: /Confirmar/ }));
    await waitFor(() =>
      expect(screen.getByRole("status").textContent).toMatch(/^Agendado\..*Não peça de novo/),
    );
  });

  it("Confirmar manda só o nonce (com loja e conversa) e mostra feito", async () => {
    mocks.confirmar.mockResolvedValue({ status: "done", acao: "agendar", ok: true, error: null });
    cartao();
    fireEvent.click(screen.getByRole("button", { name: /Confirmar/ }));
    await waitFor(() => expect(screen.getByRole("status").textContent).toBe("Agendado."));
    expect(mocks.confirmar).toHaveBeenCalledWith({
      data: { nonce: NONCE, shopId: LOJA, threadId: CONVERSA },
    });
  });

  it("horário tomado: texto claro, nada de 'feito'", async () => {
    mocks.confirmar.mockResolvedValue({
      status: "done",
      acao: "agendar",
      ok: false,
      error: "slot_taken",
    });
    cartao();
    fireEvent.click(screen.getByRole("button", { name: /Confirmar/ }));
    await waitFor(() => expect(screen.getByRole("status").textContent).toMatch(/indisponível/));
  });

  it("Descartar queima o nonce e não executa", async () => {
    mocks.cancelar.mockResolvedValue({ cancelada: true });
    cartao();
    fireEvent.click(screen.getByRole("button", { name: /Descartar/ }));
    await waitFor(() =>
      expect(screen.getByRole("status").textContent).toBe("Prévia descartada. Nada foi feito."),
    );
    expect(mocks.confirmar).not.toHaveBeenCalled();
  });

  it("falha de rede: os botões voltam", async () => {
    mocks.confirmar
      .mockRejectedValueOnce(new Error("rede"))
      .mockResolvedValueOnce({ status: "done", acao: "agendar", ok: true, error: null });
    cartao();
    fireEvent.click(screen.getByRole("button", { name: /Confirmar/ }));
    await waitFor(() => expect(screen.getByRole("status").textContent).toMatch(/Tente de novo/));
    fireEvent.click(screen.getByRole("button", { name: /Confirmar/ }));
    await waitFor(() => expect(screen.getByRole("status").textContent).toBe("Agendado."));
  });

  it("prévia sem prazo ou vencida: sem botões", () => {
    cartao({ ...previa, expiresAt: "" });
    expect(screen.queryByRole("button", { name: /Confirmar/ })).toBeNull();
    cleanup();
    cartao({ ...previa, expiresAt: "2020-01-01T00:00:00Z" });
    expect(screen.queryByRole("button", { name: /Confirmar/ })).toBeNull();
  });

  it("um cartão por nonce na conversa; só a saída pronta da ferramenta, ação conferida", () => {
    const saida = {
      status: "pending_confirmation",
      acao: "agendar",
      resumo: { servico: "Corte" },
      confirmation: { nonce: NONCE, expires_at: "2099-01-01T00:00:00Z" },
    };
    const msg = (id: string, type: string, output: unknown) =>
      ({
        id,
        role: "assistant",
        parts: [
          { type: "text", text: "sim, pode agendar" },
          { type, state: "output-available", toolCallId: id, input: {}, output },
        ],
      }) as unknown as UIMessage;
    const mapa = previasAcaoDaConversa([
      msg("a1", "tool-book_appointment", saida),
      msg("a2", "tool-book_appointment", saida),
      // ação que não bate com a ferramenta: ignorada
      msg("a3", "tool-cancel_appointment", {
        ...saida,
        confirmation: { nonce: "outro", expires_at: "x" },
      }),
    ]);
    expect(mapa.get("a1")).toHaveLength(1);
    expect(mapa.has("a2")).toBe(false);
    expect(mapa.has("a3")).toBe(false);
  });
});
