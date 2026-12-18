import { describe, expect, it, vi } from "vitest";

import {
  processSofiaDispatchOutbox,
  type SofiaDispatchFila,
  type SofiaDispatchOutboxItem,
  type SofiaDispatchOutboxStore,
} from "@/lib/sofia/sofia-dispatch-outbox.server";
import type { ConferirPrazo } from "@/lib/sofia/sofia-prazo";

const item: SofiaDispatchOutboxItem = {
  id: "outbox-1",
  shop_id: "shop-1",
  conversation_id: "conversation-1",
  message_id: "message-1",
  idempotency_key: "evolution:inst-1:ext-1",
  payload: { event: "messages.upsert", instance: "inst-1", data: { key: { id: "ext-1" } } },
  attempts: 1,
  max_attempts: 12,
  lock_token: "lock-1",
  acao_feita_em: null,
};

function storeFor(rows: SofiaDispatchOutboxItem[], failureStatus: "retry" | "dead" = "retry") {
  return {
    claim: vi.fn(async () => rows),
    complete: vi.fn(async () => {}),
    fail: vi.fn(async () => ({ status: failureStatus, nextAttemptAt: null })),
    noPrazo: vi.fn(async () => true),
    registrarAcao: vi.fn(async () => true),
    confirmacaoParaEquipe: vi.fn(async () => true),
  } satisfies SofiaDispatchOutboxStore;
}

describe("Sofia durable dispatch outbox", () => {
  it("completa a mesma lease depois que o dispatch é aceito", async () => {
    const store = storeFor([item]);
    const dispatch = vi.fn(async (_payload, row: SofiaDispatchOutboxItem) => {
      expect(row.shop_id).toBe("shop-1");
      expect(row.conversation_id).toBe("conversation-1");
      return { mode: "accepted" as const, statusCode: 202 };
    });

    await expect(processSofiaDispatchOutbox(store, dispatch)).resolves.toEqual({
      claimed: 1,
      succeeded: 1,
      retry: 0,
      dead: 0,
    });
    expect(store.complete).toHaveBeenCalledWith("outbox-1", "lock-1");
    expect(store.fail).not.toHaveBeenCalled();
  });

  it("agenda retry sem completar quando o dispatch falha", async () => {
    const store = storeFor([item]);
    const dispatch = vi.fn(async () => ({
      mode: "failed" as const,
      code: "SOFIA_CENTRAL_ADAPTER_UNAVAILABLE",
    }));

    await expect(processSofiaDispatchOutbox(store, dispatch)).resolves.toEqual({
      claimed: 1,
      succeeded: 0,
      retry: 1,
      dead: 0,
    });
    expect(store.fail).toHaveBeenCalledWith(
      "outbox-1",
      "lock-1",
      "SOFIA_CENTRAL_ADAPTER_UNAVAILABLE",
    );
    expect(store.complete).not.toHaveBeenCalled();
  });

  it("R50: o dispatch recebe a conferência do prazo com a vez desta linha", async () => {
    const store = storeFor([item]);
    const dispatch = vi.fn(async (_payload, _row, noPrazo: ConferirPrazo) => {
      expect(await noPrazo()).toBe(true);
      expect(await noPrazo("confirmar")).toBe(true);
      return { mode: "accepted" as const, statusCode: 200 };
    });

    await processSofiaDispatchOutbox(store, dispatch);

    expect(store.noPrazo).toHaveBeenNthCalledWith(1, "outbox-1", "lock-1", undefined);
    expect(store.noPrazo).toHaveBeenNthCalledWith(2, "outbox-1", "lock-1", "confirmar");
    expect(store.complete).toHaveBeenCalledWith("outbox-1", "lock-1");
  });

  it("R50: o dispatch recebe o registro da ação e a ida à equipe com a vez desta linha", async () => {
    const store = storeFor([item]);
    const dispatch = vi.fn(async (_payload, _row, _noPrazo, fila?: SofiaDispatchFila) => {
      expect(await fila!.registrarAcao()).toBe(true);
      expect(await fila!.registrarAcao("Confirmado!")).toBe(true);
      expect(await fila!.paraEquipe()).toBe(true);
      return { mode: "accepted" as const, statusCode: 200 };
    });

    await processSofiaDispatchOutbox(store, dispatch);
    expect(store.registrarAcao).toHaveBeenNthCalledWith(1, "outbox-1", "lock-1", undefined);
    expect(store.registrarAcao).toHaveBeenNthCalledWith(2, "outbox-1", "lock-1", "Confirmado!");
    expect(store.confirmacaoParaEquipe).toHaveBeenCalledWith("outbox-1", "lock-1");
  });

  it("R50: fora do prazo a linha já morreu no banco; não completa nem falha (perderia a vez)", async () => {
    const store = storeFor([item]);
    const dispatch = vi.fn(async () => ({ mode: "expired" as const }));

    await expect(processSofiaDispatchOutbox(store, dispatch)).resolves.toEqual({
      claimed: 1,
      succeeded: 0,
      retry: 0,
      dead: 1,
    });
    expect(store.complete).not.toHaveBeenCalled();
    expect(store.fail).not.toHaveBeenCalled();
  });

  it("não despacha payload não-objeto e preserva a lease para retry", async () => {
    const invalid = { ...item, payload: [] } as SofiaDispatchOutboxItem;
    const store = storeFor([invalid]);
    const dispatch = vi.fn();

    await processSofiaDispatchOutbox(store, dispatch);

    expect(dispatch).not.toHaveBeenCalled();
    expect(store.fail).toHaveBeenCalledWith("outbox-1", "lock-1", "sofia_outbox_payload_invalid");
  });
});
