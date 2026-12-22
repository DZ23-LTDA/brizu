import { beforeEach, describe, expect, it, vi } from "vitest";

const { centralMock, centralLigadaMock, localMock, reenvioMock, avisoMock } = vi.hoisted(() => ({
  centralMock: vi.fn(),
  centralLigadaMock: vi.fn(() => false),
  localMock: vi.fn(),
  reenvioMock: vi.fn(),
  avisoMock: vi.fn(),
}));

vi.mock("@/lib/sofia/sofia-confirmacao-pendente.server", () => ({
  reenviarConfirmacaoPendente: reenvioMock,
  avisarEquipeSemRegistro: avisoMock,
}));

vi.mock("@/lib/sofia/sofia-central-adapter.server", () => ({
  dispatchBarberEvolutionEventToSofiaCentral: centralMock,
  centralDaSofiaLigada: centralLigadaMock,
}));

vi.mock("@/lib/sofia/sofia-barber.server", () => ({
  sofiaBarberReply: localMock,
}));

import {
  dispatchBarberSofiaOutboxItem,
  type SofiaDispatchOutboxItem,
} from "@/lib/sofia/sofia-dispatch-outbox.server";
import { idDaConfirmacao } from "@/lib/sofia/sofia-registro-do-envio.server";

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
  acao_feita_em: null,
};

const noPrazo = vi.fn(async () => true);

describe("Barber Sofia outbox default dispatch", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    noPrazo.mockResolvedValue(true);
    centralLigadaMock.mockReturnValue(false);
  });

  describe("R50 lote 4b: a central passa pela reserva do envio", () => {
    const filaCom = (reserva: string, ordem: string[] = []) => ({
      registrarAcao: vi.fn(async () => true),
      paraEquipe: vi.fn(async () => true),
      reservarEnvio: vi.fn(async () => {
        ordem.push("reserva");
        return reserva as "reservado";
      }),
    });

    it("central ligada: reserva antes de entregar o evento a ela", async () => {
      centralLigadaMock.mockReturnValue(true);
      const ordem: string[] = [];
      const fila = filaCom("reservado", ordem);
      centralMock.mockImplementationOnce(async () => {
        ordem.push("central");
        return { mode: "accepted", statusCode: 202 };
      });

      await expect(dispatchBarberSofiaOutboxItem(payload, item, noPrazo, fila)).resolves.toEqual({
        mode: "accepted",
        statusCode: 202,
      });
      expect(ordem).toEqual(["reserva", "central"]);
      expect(localMock).not.toHaveBeenCalled();
    });

    it.each([
      ["ja_enviado", { mode: "accepted", statusCode: 208 }],
      ["em_andamento", { mode: "failed", code: "SOFIA_ENVIO_EM_ANDAMENTO" }],
      ["revisao", { mode: "expired" }],
      ["sem_vez", { mode: "expired" }],
    ])("central ligada e reserva %s: nada vai à central", async (reserva, esperado) => {
      centralLigadaMock.mockReturnValue(true);
      const fila = filaCom(reserva);

      await expect(dispatchBarberSofiaOutboxItem(payload, item, noPrazo, fila)).resolves.toEqual(
        esperado,
      );
      expect(centralMock).not.toHaveBeenCalled();
      expect(localMock).not.toHaveBeenCalled();
    });

    it("central ligada e chamada sem a fila: nada vai à central (falha fechada)", async () => {
      centralLigadaMock.mockReturnValue(true);

      await expect(dispatchBarberSofiaOutboxItem(payload, item, noPrazo)).resolves.toEqual({
        mode: "failed",
        code: "SOFIA_CENTRAL_SEM_RESERVA",
      });
      expect(centralMock).not.toHaveBeenCalled();
      expect(localMock).not.toHaveBeenCalled();
    });

    it("central desligada: a reserva fica para a Sofia local (o despacho não reserva antes)", async () => {
      const fila = filaCom("reservado");
      centralMock.mockResolvedValueOnce({ mode: "disabled" });
      localMock.mockResolvedValueOnce({ ok: true, text: "feito" });

      await dispatchBarberSofiaOutboxItem(payload, item, noPrazo, fila);
      expect(fila.reservarEnvio).not.toHaveBeenCalled();
      expect(localMock).toHaveBeenCalled();
    });
  });

  it("R50: fora do prazo não entrega à central nem à Sofia local", async () => {
    noPrazo.mockResolvedValueOnce(false);

    await expect(dispatchBarberSofiaOutboxItem(payload, item, noPrazo)).resolves.toEqual({
      mode: "expired",
    });
    expect(centralMock).not.toHaveBeenCalled();
    expect(localMock).not.toHaveBeenCalled();
  });

  it("R50: ação já feita numa tentativa anterior: só reenvia a confirmação (sem central, sem modelo)", async () => {
    const fila = {
      registrarAcao: vi.fn(async () => true),
      paraEquipe: vi.fn(async () => true),
      reservarEnvio: vi.fn(async () => "reservado" as const),
    };
    const comAcao = { ...item, acao_feita_em: "2026-12-18T10:00:00.000Z" };
    reenvioMock.mockResolvedValueOnce({ mode: "accepted", statusCode: 200 });

    await expect(dispatchBarberSofiaOutboxItem(payload, comAcao, noPrazo, fila)).resolves.toEqual({
      mode: "accepted",
      statusCode: 200,
    });
    expect(reenvioMock).toHaveBeenCalledWith(
      payload,
      comAcao,
      noPrazo,
      fila.paraEquipe,
      fila.reservarEnvio,
    );
    expect(centralMock).not.toHaveBeenCalled();
    expect(localMock).not.toHaveBeenCalled();
    expect(noPrazo).not.toHaveBeenCalled();
  });

  it("R50: a Sofia local recebe o registro da ação do item da fila", async () => {
    const fila = {
      registrarAcao: vi.fn(async () => true),
      paraEquipe: vi.fn(async () => true),
      reservarEnvio: vi.fn(async () => "reservado" as const),
    };
    centralMock.mockResolvedValueOnce({ mode: "disabled" });
    localMock.mockResolvedValueOnce({ ok: true });

    await dispatchBarberSofiaOutboxItem(payload, item, noPrazo, fila);
    expect(localMock).toHaveBeenCalledWith(
      "shop-a",
      "conversation-a",
      "message-a",
      noPrazo,
      expect.any(Function),
      idDaConfirmacao("outbox-a"),
      fila.reservarEnvio,
    );
    const registrar = localMock.mock.calls[0]![4] as (t?: string) => Promise<boolean>;
    await expect(registrar("texto")).resolves.toBe(true);
    expect(fila.registrarAcao).toHaveBeenCalledWith("texto");
    expect(reenvioMock).not.toHaveBeenCalled();
    expect(avisoMock).not.toHaveBeenCalled();
  });

  it("R50: a ação feita sem registro (erro no banco) e a confirmação que não saiu vão para a equipe", async () => {
    const fila = {
      registrarAcao: vi.fn(async () => {
        throw new Error("banco fora");
      }),
      paraEquipe: vi.fn(async () => true),
      reservarEnvio: vi.fn(async () => "reservado" as const),
    };
    centralMock.mockResolvedValueOnce({ mode: "disabled" });
    localMock.mockImplementationOnce(async (...args: unknown[]) => {
      const registrar = args[4] as () => Promise<boolean>;
      await registrar().catch(() => undefined);
      return { ok: false, skipped: "send_failed" };
    });
    avisoMock.mockResolvedValueOnce(true);

    await expect(dispatchBarberSofiaOutboxItem(payload, item, noPrazo, fila)).resolves.toEqual({
      mode: "accepted",
      statusCode: 204,
    });
    expect(avisoMock).toHaveBeenCalledWith(item);
  });

  it("R50: o registro recusado (a vez venceu durante a ação) chama a equipe mesmo fora do prazo", async () => {
    const fila = {
      registrarAcao: vi.fn(async () => false),
      paraEquipe: vi.fn(async () => true),
      reservarEnvio: vi.fn(async () => "reservado" as const),
    };
    centralMock.mockResolvedValueOnce({ mode: "disabled" });
    localMock.mockImplementationOnce(async (...args: unknown[]) => {
      const registrar = args[4] as (t?: string) => Promise<boolean>;
      await registrar();
      await registrar("texto");
      return { ok: false, skipped: "fora_do_prazo" };
    });
    avisoMock.mockResolvedValueOnce(true);

    await expect(dispatchBarberSofiaOutboxItem(payload, item, noPrazo, fila)).resolves.toEqual({
      mode: "expired",
    });
    expect(avisoMock).toHaveBeenCalledWith(item);
  });

  it("R50: o registro que falhou e depois deu certo não chama a equipe", async () => {
    let vez = 0;
    const fila = {
      registrarAcao: vi.fn(async () => {
        vez += 1;
        if (vez === 1) throw new Error("banco fora");
        return true;
      }),
      paraEquipe: vi.fn(async () => true),
      reservarEnvio: vi.fn(async () => "reservado" as const),
    };
    centralMock.mockResolvedValueOnce({ mode: "disabled" });
    localMock.mockImplementationOnce(async (...args: unknown[]) => {
      const registrar = args[4] as (t?: string) => Promise<boolean>;
      await registrar().catch(() => undefined);
      await registrar("texto");
      return { ok: false, skipped: "send_failed" };
    });

    const r = await dispatchBarberSofiaOutboxItem(payload, item, noPrazo, fila);
    expect(r).toMatchObject({ mode: "failed" });
    expect(avisoMock).not.toHaveBeenCalled();
  });

  it("R50: a Sofia local que passou do prazo antes de enviar devolve 'expired'", async () => {
    centralMock.mockResolvedValueOnce({ mode: "disabled" });
    localMock.mockResolvedValueOnce({ ok: false, skipped: "fora_do_prazo" });

    await expect(dispatchBarberSofiaOutboxItem(payload, item, noPrazo)).resolves.toEqual({
      mode: "expired",
    });
  });

  it("R50: a reserva negada pela resposta já gravada completa a linha sem enviar (208)", async () => {
    centralMock.mockResolvedValueOnce({ mode: "disabled" });
    localMock.mockResolvedValueOnce({ ok: false, skipped: "envio_ja_registrado" });

    await expect(dispatchBarberSofiaOutboxItem(payload, item, noPrazo)).resolves.toEqual({
      mode: "accepted",
      statusCode: 208,
    });
  });

  it("R50: a reserva que mandou a linha para revisão não completa nem falha (expired)", async () => {
    centralMock.mockResolvedValueOnce({ mode: "disabled" });
    localMock.mockResolvedValueOnce({ ok: false, skipped: "envio_a_revisar" });

    await expect(dispatchBarberSofiaOutboxItem(payload, item, noPrazo)).resolves.toEqual({
      mode: "expired",
    });
  });

  it("R50: o envio em andamento em outra tentativa volta à fila (falha, tenta depois)", async () => {
    centralMock.mockResolvedValueOnce({ mode: "disabled" });
    localMock.mockResolvedValueOnce({ ok: false, skipped: "envio_em_andamento" });

    await expect(dispatchBarberSofiaOutboxItem(payload, item, noPrazo)).resolves.toEqual({
      mode: "failed",
      code: "SOFIA_ENVIO_EM_ANDAMENTO",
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
    // sem o registro da ação (chamada sem fila): o quinto argumento vai vazio
    expect(localMock).toHaveBeenCalledWith(
      "shop-a",
      "conversation-a",
      "message-a",
      noPrazo,
      undefined,
      // o id fixo da resposta vem do item da fila (a reserva e o reenvio procuram por ele)
      idDaConfirmacao("outbox-a"),
      // sem a fila, sem a reserva do envio
      undefined,
    );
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
