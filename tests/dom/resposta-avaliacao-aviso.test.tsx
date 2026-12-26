import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

/*
 * Resposta do estabelecimento a uma avaliação (OwnerReplyEditor em
 * src/components/shop/shop-reviews.tsx): o servidor (notifyReviewReply)
 * devolve { whatsapp, email } com o status de cada canal. A tela só confirma
 * "Cliente notificado no WhatsApp" com whatsapp === "sent", e o botão fica
 * travado até o aviso terminar (decisão do orquestrador, 2026-12-02).
 */
const mocks = vi.hoisted(() => ({
  notify: vi.fn(),
  update: vi.fn(),
  sucesso: vi.fn(),
  erro: vi.fn(),
}));

vi.mock("@tanstack/react-start", () => ({ useServerFn: () => mocks.notify }));
vi.mock("@/lib/clientes/review-notifications.functions", () => ({ notifyReviewReply: vi.fn() }));
vi.mock("@/hooks/use-auth", () => ({ useAuth: () => ({ user: null }) }));
vi.mock("sonner", () => ({ toast: { success: mocks.sucesso, error: mocks.erro } }));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    from: () => ({
      update: (valores: unknown) => {
        mocks.update(valores);
        const filtro = {
          eq: () => filtro,
          then: (ok: (v: unknown) => unknown) => Promise.resolve({ error: null }).then(ok),
        };
        return filtro;
      },
    }),
  },
}));

import { AVISO_PRAZO_MS, OwnerReplyEditor, type Review } from "@/components/shop/shop-reviews";

const REVIEW: Review = {
  id: "review-a",
  user_id: "cliente-a",
  author_name: "Cliente Teste",
  rating: 5,
  comment: "Ótimo",
  created_at: "2026-12-01T12:00:00Z",
  owner_reply: null,
  owner_replied_at: null,
  customer_reply: null,
  customer_replied_at: null,
};

function abrirEResponder(onSaved = vi.fn()) {
  render(<OwnerReplyEditor review={REVIEW} shopId="shop-a" onSaved={onSaved} />);
  fireEvent.click(screen.getByRole("button", { name: /Responder/ }));
  fireEvent.change(screen.getByPlaceholderText("Resposta do estabelecimento..."), {
    target: { value: "Obrigado pela visita!" },
  });
  return onSaved;
}

beforeEach(() => {
  mocks.notify.mockReset();
  mocks.update.mockReset();
  mocks.sucesso.mockReset();
  mocks.erro.mockReset();
});

describe("resposta da avaliação: aviso ao cliente", () => {
  it('com whatsapp "sent", mostra "Cliente notificado no WhatsApp"', async () => {
    mocks.notify.mockResolvedValue({ whatsapp: "sent", email: "skipped" });
    const onSaved = abrirEResponder();
    fireEvent.click(screen.getByRole("button", { name: /Salvar/ }));
    await waitFor(() => expect(onSaved).toHaveBeenCalledTimes(1));
    expect(mocks.notify).toHaveBeenCalledWith({ data: { reviewId: "review-a" } });
    expect(mocks.sucesso).toHaveBeenCalledWith("Resposta publicada");
    expect(mocks.sucesso).toHaveBeenCalledWith("Cliente notificado no WhatsApp");
  });

  it.each([
    [{ whatsapp: "skipped", email: "sent" }],
    [{ whatsapp: "failed", email: "skipped" }],
    [{ skipped: "no_reply" }],
    [null],
  ])("sem whatsapp sent (%j), não diz que notificou", async (resposta) => {
    mocks.notify.mockResolvedValue(resposta);
    const onSaved = abrirEResponder();
    fireEvent.click(screen.getByRole("button", { name: /Salvar/ }));
    await waitFor(() => expect(onSaved).toHaveBeenCalledTimes(1));
    expect(mocks.sucesso).toHaveBeenCalledWith("Resposta publicada");
    expect(mocks.sucesso).not.toHaveBeenCalledWith("Cliente notificado no WhatsApp");
  });

  it("falha no aviso não desfaz a resposta publicada", async () => {
    mocks.notify.mockRejectedValue(new Error("rede"));
    const onSaved = abrirEResponder();
    fireEvent.click(screen.getByRole("button", { name: /Salvar/ }));
    await waitFor(() => expect(onSaved).toHaveBeenCalledTimes(1));
    expect(mocks.sucesso).toHaveBeenCalledWith("Resposta publicada");
    expect(mocks.erro).not.toHaveBeenCalled();
  });

  it("envio que pendura: depois do prazo o editor fecha, sem dizer que notificou", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      mocks.notify.mockReturnValue(new Promise(() => {}));
      const onSaved = abrirEResponder();
      fireEvent.click(screen.getByRole("button", { name: /Salvar/ }));
      await waitFor(() => expect(mocks.notify).toHaveBeenCalledTimes(1));
      expect(onSaved).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(AVISO_PRAZO_MS + 10);
      await waitFor(() => expect(onSaved).toHaveBeenCalledTimes(1));
      expect(mocks.sucesso).not.toHaveBeenCalledWith("Cliente notificado no WhatsApp");
    } finally {
      vi.useRealTimers();
    }
  });

  it("o botão fica travado durante o envio: o segundo clique não envia de novo", async () => {
    let liberar: (v: unknown) => void = () => {};
    mocks.notify.mockReturnValue(new Promise((ok) => (liberar = ok)));
    const onSaved = abrirEResponder();
    const salvar = screen.getByRole("button", { name: /Salvar/ });
    fireEvent.click(salvar);
    await waitFor(() => expect(mocks.notify).toHaveBeenCalledTimes(1));
    expect(salvar).toBeDisabled();
    expect(screen.getByRole("button", { name: /Cancelar/ })).toBeDisabled();
    expect(screen.getByPlaceholderText("Resposta do estabelecimento...")).toBeDisabled();
    fireEvent.click(salvar);
    fireEvent.click(salvar);
    expect(mocks.update).toHaveBeenCalledTimes(1);
    expect(mocks.notify).toHaveBeenCalledTimes(1);
    liberar({ whatsapp: "sent" });
    await waitFor(() => expect(onSaved).toHaveBeenCalledTimes(1));
    expect(mocks.notify).toHaveBeenCalledTimes(1);
  });
});
