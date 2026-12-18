import { beforeEach, describe, expect, it, vi } from "vitest";

const { centralMock, localMock } = vi.hoisted(() => ({
  centralMock: vi.fn(),
  localMock: vi.fn(),
}));

vi.mock("@/lib/sofia/sofia-central-adapter.server", () => ({
  dispatchBarberEvolutionEventToSofiaCentral: centralMock,
}));

vi.mock("@/lib/sofia/sofia-barber.server", () => ({
  sofiaBarberReply: localMock,
}));

import {
  dispatchBarberSofiaOutboxItem,
  type SofiaDispatchOutboxItem,
} from "@/lib/sofia/sofia-dispatch-outbox.server";

const payload = {
  event: "messages.upsert",
  instance: "inst-a",
  data: { key: { id: "ext-a" } },
};

const item: SofiaDispatchOutboxItem = {
  id: "outbox-a",
  shop_id: "shop-a",
  conversation_id: "conversation-a",
  message_id: "message-a",
  idempotency_key: "evolution:inst-a:ext-a",
  payload,
  attempts: 1,
  max_attempts: 12,
  lock_token: "lease-a",
};

const noPrazo = vi.fn(async () => true);

describe("Barber Sofia outbox default dispatch", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    noPrazo.mockResolvedValue(true);
  });

  it("R50: fora do prazo não entrega à central nem à Sofia local", async () => {
    noPrazo.mockResolvedValueOnce(false);

    await expect(dispatchBarberSofiaOutboxItem(payload, item, noPrazo)).resolves.toEqual({
      mode: "expired",
    });
    expect(centralMock).not.toHaveBeenCalled();
    expect(localMock).not.toHaveBeenCalled();
  });

  it("R50: a Sofia local que passou do prazo antes de enviar devolve 'expired'", async () => {
    centralMock.mockResolvedValueOnce({ mode: "disabled" });
    localMock.mockResolvedValueOnce({ ok: false, skipped: "fora_do_prazo" });

    await expect(dispatchBarberSofiaOutboxItem(payload, item, noPrazo)).resolves.toEqual({
      mode: "expired",
    });
  });

  it("envia ao núcleo com uma chave idempotente estável e não duplica localmente", async () => {
    centralMock.mockResolvedValueOnce({ mode: "accepted", statusCode: 202 });

    await expect(dispatchBarberSofiaOutboxItem(payload, item, noPrazo)).resolves.toEqual({
      mode: "accepted",
      statusCode: 202,
    });
    expect(centralMock).toHaveBeenCalledWith(payload, fetch, "sofia-outbox:outbox-a");
    expect(localMock).not.toHaveBeenCalled();
  });

  it("usa o tenant da linha para a Sofia local quando o núcleo está desabilitado", async () => {
    centralMock.mockResolvedValueOnce({ mode: "disabled" });
    localMock.mockResolvedValueOnce({ ok: true, text: "feito" });

    await expect(dispatchBarberSofiaOutboxItem(payload, item, noPrazo)).resolves.toEqual({
      mode: "accepted",
      statusCode: 200,
    });
    expect(localMock).toHaveBeenCalledWith("shop-a", "conversation-a", "message-a", noPrazo);
  });

  it("não cai para o local depois de falha ambígua do núcleo", async () => {
    centralMock.mockResolvedValueOnce({
      mode: "failed",
      code: "SOFIA_CENTRAL_ADAPTER_UNAVAILABLE",
    });

    await expect(dispatchBarberSofiaOutboxItem(payload, item, noPrazo)).resolves.toEqual({
      mode: "failed",
      code: "SOFIA_CENTRAL_ADAPTER_UNAVAILABLE",
    });
    expect(localMock).not.toHaveBeenCalled();
  });

  it("conclui skips de negócio sem repetir respostas, mas preserva falhas para retry", async () => {
    centralMock.mockResolvedValue({ mode: "disabled" });
    localMock.mockResolvedValueOnce({ ok: false, skipped: "ai_paused_conv" });
    await expect(dispatchBarberSofiaOutboxItem(payload, item, noPrazo)).resolves.toEqual({
      mode: "accepted",
      statusCode: 204,
    });

    localMock.mockResolvedValueOnce({ ok: false, skipped: "send_failed" });
    await expect(dispatchBarberSofiaOutboxItem(payload, item, noPrazo)).resolves.toEqual({
      mode: "failed",
      code: "send_failed",
    });
  });

  it("loja sem agendamento (F26-5B): frase já enviada ou conversa já com a equipe encerra o item; falha antes da reserva volta para a fila", async () => {
    centralMock.mockResolvedValue({ mode: "disabled" });
    localMock.mockResolvedValueOnce({ ok: false, skipped: "loja_sem_agendamento_ja_avisada" });
    await expect(dispatchBarberSofiaOutboxItem(payload, item, noPrazo)).resolves.toEqual({
      mode: "accepted",
      statusCode: 204,
    });

    localMock.mockResolvedValueOnce({ ok: false, skipped: "loja_sem_agendamento_sem_registro" });
    await expect(dispatchBarberSofiaOutboxItem(payload, item, noPrazo)).resolves.toEqual({
      mode: "accepted",
      statusCode: 204,
    });

    localMock.mockResolvedValueOnce({
      ok: false,
      skipped: "loja_sem_agendamento_conferencia_falhou",
    });
    await expect(dispatchBarberSofiaOutboxItem(payload, item, noPrazo)).resolves.toEqual({
      mode: "failed",
      code: "loja_sem_agendamento_conferencia_falhou",
    });
  });
});
