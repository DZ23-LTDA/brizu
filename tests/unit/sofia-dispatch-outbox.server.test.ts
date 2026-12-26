import { describe, expect, it, vi } from "vitest";

import {
  createSupabaseSofiaDispatchOutboxStore,
  envioIncerto,
  processSofiaDispatchOutbox,
  type SofiaDispatchFila,
  type SofiaDispatchOutboxItem,
  type SofiaDispatchOutboxStore,
} from "@/lib/sofia/sofia-dispatch-outbox.server";
import type { ConferirPrazo } from "@/lib/sofia/sofia-prazo";
import { idDaConfirmacao } from "@/lib/sofia/sofia-registro-do-envio.server";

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
    reservarEnvio: vi.fn(async () => "reservado" as const),
    liberarEnvio: vi.fn(async () => true),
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

  it("R50: a reserva do envio vai com a vez desta linha e o id fixo do item", async () => {
    const store = storeFor([item]);
    const dispatch = vi.fn(async (_payload, _row, _noPrazo, fila?: SofiaDispatchFila) => {
      expect(await fila!.reservarEnvio()).toBe("reservado");
      return { mode: "accepted" as const, statusCode: 200 };
    });

    await processSofiaDispatchOutbox(store, dispatch);
    expect(store.reservarEnvio).toHaveBeenCalledWith(
      "outbox-1",
      "lock-1",
      idDaConfirmacao("outbox-1"),
    );
    expect(store.liberarEnvio).not.toHaveBeenCalled();
  });

  it("R50: a resposta com falha (o envio certamente não saiu) solta a reserva antes de devolver à fila", async () => {
    const store = storeFor([item]);
    const ordem: string[] = [];
    store.liberarEnvio.mockImplementation(async () => {
      ordem.push("liberar");
      return true;
    });
    store.fail.mockImplementation(async () => {
      ordem.push("fail");
      return { status: "retry" as const, nextAttemptAt: null };
    });
    const dispatch = vi.fn(async () => ({ mode: "failed" as const, code: "envio_recusado" }));

    await processSofiaDispatchOutbox(store, dispatch);
    expect(store.liberarEnvio).toHaveBeenCalledWith("outbox-1", "lock-1");
    expect(ordem).toEqual(["liberar", "fail"]);
  });

  it.each([
    "send_error",
    "send_error:Evolution /message/sendWhatsAppAudio 503",
    "SOFIA_CONFIRMACAO_REENVIO_FALHOU:send_error",
    "SOFIA_CENTRAL_ADAPTER_UNAVAILABLE",
    "SOFIA_CENTRAL_ADAPTER_REJECTED:503",
  ])(
    "R50 lote 4a/4b: envio incerto (%s) NÃO solta a reserva: revisão, não reenvio",
    async (code) => {
      const store = storeFor([item]);
      const dispatch = vi.fn(async () => ({ mode: "failed" as const, code }));

      await processSofiaDispatchOutbox(store, dispatch);
      expect(store.liberarEnvio).not.toHaveBeenCalled();
      expect(store.fail).toHaveBeenCalledWith("outbox-1", "lock-1", code);
    },
  );

  it("R50 lote 4a: envioIncerto separa o incerto do que certamente não saiu", () => {
    for (const incerto of [
      "send_error",
      "send_error:x",
      "SOFIA_CONFIRMACAO_REENVIO_FALHOU:send_error",
      "SOFIA_CENTRAL_ADAPTER_UNAVAILABLE",
      "SOFIA_CENTRAL_ADAPTER_REJECTED:500",
      "SOFIA_CENTRAL_ADAPTER_REJECTED:408",
      // com um sufixo do adaptador depois de ":": o código mais longo não vira "certo"
      "SOFIA_CENTRAL_ADAPTER_UNAVAILABLE:timeout",
      "SOFIA_CENTRAL_ADAPTER_REJECTED:503:corpo vazio",
      "SOFIA_CENTRAL_ADAPTER_REJECTED:408:",
      // recusa fora do formato <3 dígitos>[:detalhe]: sem o status, incerta
      "SOFIA_CENTRAL_ADAPTER_REJECTED",
      "SOFIA_CENTRAL_ADAPTER_REJECTED:5031",
      "SOFIA_CENTRAL_ADAPTER_REJECTED:503corpo",
      "SOFIA_CENTRAL_ADAPTER_REJECTED:",
    ]) {
      expect(envioIncerto(incerto)).toBe(true);
    }
    for (const certo of [
      "envio_recusado",
      "envio_recusado:send_error no texto do erro",
      "SOFIA_CONFIRMACAO_REENVIO_FALHOU:envio_recusado",
      "tts_failed",
      "not_connected",
      "SOFIA_ENVIO_EM_ANDAMENTO",
      "SOFIA_CENTRAL_HTTP:503",
      "SOFIA_CENTRAL_ADAPTER_CONFIG_INVALID",
      "SOFIA_CENTRAL_ADAPTER_REJECTED:400",
      "SOFIA_CENTRAL_ADAPTER_REJECTED:429",
      "SOFIA_CENTRAL_ADAPTER_REJECTED:404:não achou",
      // outro código que só começa igual não é o da central sem resposta
      "SOFIA_CENTRAL_ADAPTER_UNAVAILABLE_AGORA",
      "SOFIA_CENTRAL_ADAPTER_REJECTEDX:503",
      "send_errors",
    ]) {
      expect(envioIncerto(certo)).toBe(false);
    }
  });

  it("R50 lote 4b: envio em andamento (outra tentativa reservou) não solta a reserva nem devolve a falha", async () => {
    const store = storeFor([item]);
    const dispatch = vi.fn(async () => ({
      mode: "failed" as const,
      code: "SOFIA_ENVIO_EM_ANDAMENTO",
    }));

    await expect(processSofiaDispatchOutbox(store, dispatch)).resolves.toEqual({
      claimed: 1,
      succeeded: 0,
      retry: 1,
      dead: 0,
    });
    // o fail derrubaria a reserva sem dono de um item antigo (gatilho da 2970)
    expect(store.liberarEnvio).not.toHaveBeenCalled();
    expect(store.fail).not.toHaveBeenCalled();
    expect(store.complete).not.toHaveBeenCalled();
  });

  it("R50 lote 4b: o em andamento também casa com um prefixo de código (X:SOFIA_ENVIO_EM_ANDAMENTO)", async () => {
    const store = storeFor([item]);
    const dispatch = vi.fn(async () => ({
      mode: "failed" as const,
      code: "SOFIA_CONFIRMACAO_REENVIO_FALHOU:SOFIA_ENVIO_EM_ANDAMENTO",
    }));

    await processSofiaDispatchOutbox(store, dispatch);
    expect(store.liberarEnvio).not.toHaveBeenCalled();
    expect(store.fail).not.toHaveBeenCalled();
  });

  it("R50 lote 4b: linha com a reserva sem dono não devolve falha nenhuma à fila (exceção inclusive)", async () => {
    const semDono = { ...item, reserva_sem_dono: true };
    for (const dispatch of [
      vi.fn(async () => {
        throw new Error("timeout na RPC da reserva");
      }),
      vi.fn(async () => ({ mode: "failed" as const, code: "envio_recusado" })),
      vi.fn(async () => ({
        mode: "failed" as const,
        code: "SOFIA_CENTRAL_ADAPTER_CONFIG_INVALID",
      })),
    ]) {
      const store = storeFor([semDono]);
      await expect(processSofiaDispatchOutbox(store, dispatch)).resolves.toMatchObject({
        retry: 1,
      });
      // o fail (processing -> retry) faria trg_sofia_reserva_sem_dono_cai derrubar a reserva
      expect(store.fail).not.toHaveBeenCalled();
      expect(store.liberarEnvio).not.toHaveBeenCalled();
      expect(store.complete).not.toHaveBeenCalled();
    }
    // aceita: completa normalmente
    const store = storeFor([semDono]);
    await processSofiaDispatchOutbox(
      store,
      vi.fn(async () => ({ mode: "accepted" as const, statusCode: 208 })),
    );
    expect(store.complete).toHaveBeenCalledWith("outbox-1", "lock-1");
  });

  it("R50 lote 4b: o claim marca a reserva sem dono (enviando_desde sem envio_token)", async () => {
    const linha = (extra: Record<string, unknown>) => ({
      id: "outbox-1",
      shop_id: "shop-1",
      conversation_id: "conversation-1",
      message_id: "message-1",
      idempotency_key: "k",
      payload: {},
      attempts: 1,
      max_attempts: 12,
      lock_token: "lock-1",
      acao_feita_em: null,
      ...extra,
    });
    const rows = [
      linha({ enviando_desde: "2026-12-22T10:00:00Z", envio_token: null }),
      linha({ enviando_desde: "2026-12-22T10:00:00Z", envio_token: "lock-0" }),
      linha({ enviando_desde: null, envio_token: null }),
    ];
    const admin = { rpc: vi.fn(async () => ({ data: rows, error: null })) };
    const store = createSupabaseSofiaDispatchOutboxStore(
      admin as unknown as Parameters<typeof createSupabaseSofiaDispatchOutboxStore>[0],
    );
    const pegos = await store.claim(3);
    expect(pegos.map((p) => p.reserva_sem_dono)).toEqual([true, false, false]);
  });

  it("R50 lote 4b: sem a fila não houve reserva: não chama a liberação, só devolve a falha", async () => {
    const store = storeFor([item]);
    const dispatch = vi.fn(async () => ({
      mode: "failed" as const,
      code: "SOFIA_CENTRAL_SEM_RESERVA",
    }));

    await processSofiaDispatchOutbox(store, dispatch);
    expect(store.liberarEnvio).not.toHaveBeenCalled();
    expect(store.fail).toHaveBeenCalledWith("outbox-1", "lock-1", "SOFIA_CENTRAL_SEM_RESERVA");
  });

  it("R50: uma exceção depois da reserva NÃO solta (não se sabe se saiu: revisão, não reenvio)", async () => {
    const store = storeFor([item]);
    const dispatch = vi.fn(async () => {
      throw new Error("caiu no meio do envio");
    });

    await processSofiaDispatchOutbox(store, dispatch);
    expect(store.liberarEnvio).not.toHaveBeenCalled();
    expect(store.fail).toHaveBeenCalledWith("outbox-1", "lock-1", "caiu no meio do envio");
  });

  it("R50: erro ao soltar a reserva não impede devolver a falha à fila", async () => {
    const store = storeFor([item]);
    store.liberarEnvio.mockRejectedValueOnce(new Error("banco fora"));
    const dispatch = vi.fn(async () => ({ mode: "failed" as const, code: "envio_recusado" }));

    await expect(processSofiaDispatchOutbox(store, dispatch)).resolves.toMatchObject({ retry: 1 });
    expect(store.fail).toHaveBeenCalledWith("outbox-1", "lock-1", "envio_recusado");
  });

  it("R50: linha aceita ou fora do prazo não solta a reserva", async () => {
    for (const resultado of [
      { mode: "accepted" as const, statusCode: 200 },
      { mode: "expired" as const },
    ]) {
      const store = storeFor([item]);
      await processSofiaDispatchOutbox(
        store,
        vi.fn(async () => resultado),
      );
      expect(store.liberarEnvio).not.toHaveBeenCalled();
    }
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
