import { beforeEach, describe, expect, it, vi } from "vitest";

const { centralMock, centralLigadaMock, localMock, reenvioMock, avisoMock } = vi.hoisted(() => ({
  centralMock: vi.fn(),
  centralLigadaMock: vi.fn(() => false),
  localMock: vi.fn(),
  reenvioMock: vi.fn(),
  avisoMock: vi.fn(),
}));

const eventoMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/sofia/sofia-evento-da-central.server", () => ({ eventoDaCentral: eventoMock }));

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
  processSofiaDispatchOutbox,
  type SofiaDispatchOutboxItem,
  type SofiaDispatchOutboxStore,
} from "@/lib/sofia/sofia-dispatch-outbox.server";
import { JANELA_DO_ENVIO_EM_ANDAMENTO_S, type ResultadoDaReserva } from "@/lib/sofia/sofia-prazo";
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
    eventoMock.mockResolvedValue({ remontado: true });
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
      // a fila guarda só o id: à central vai o evento remontado do banco
      expect(centralMock.mock.calls[0]?.[0]).toEqual({ remontado: true });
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

    it("central ligada e mensagem sumida: falha sem reservar nem enviar", async () => {
      centralLigadaMock.mockReturnValue(true);
      eventoMock.mockResolvedValueOnce(null);
      const fila = filaCom("reservado");

      await expect(dispatchBarberSofiaOutboxItem(payload, item, noPrazo, fila)).resolves.toEqual({
        mode: "failed",
        code: "SOFIA_CENTRAL_SEM_MENSAGEM",
      });
      expect(fila.reservarEnvio).not.toHaveBeenCalled();
      expect(centralMock).not.toHaveBeenCalled();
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

  // A fila em memória com as regras de brizu_sofia_reservar_envio,
  // brizu_sofia_liberar_envio, fail_sofia_dispatch_outbox e do gatilho
  // trg_sofia_reserva_sem_dono_cai (migração 20261124002970): cada claim dá uma
  // vez nova; a reserva é da vez que a fez (ou sem dono, a de um item antigo).
  describe("R50 lote 4b: a entrega à central não se repete depois de uma tentativa que caiu", () => {
    function filaDoBanco(reservaInicial: { token: string | null } | null) {
      let agora = 0;
      let vezes = 0;
      const estado = {
        status: "pending" as string,
        lock: null as string | null,
        reserva: reservaInicial ? { ...reservaInicial, desde: agora } : null,
      };
      const store = {
        claim: vi.fn(async () => {
          if (estado.status === "dead") return [];
          estado.status = "processing";
          estado.lock = `vez-${++vezes}`;
          // o claim devolve a linha inteira: a reserva sem dono vem com ela
          const semDono = estado.reserva !== null && estado.reserva.token === null;
          return [{ ...item, attempts: vezes, lock_token: estado.lock, reserva_sem_dono: semDono }];
        }),
        complete: vi.fn(async () => {
          estado.status = "done";
        }),
        fail: vi.fn(async (_id: string, lock: string) => {
          if (estado.lock !== lock) throw new Error("vez perdida");
          estado.status = "retry";
          estado.lock = null;
          // o gatilho: a reserva sem dono cai quando a linha volta à fila
          if (estado.reserva && estado.reserva.token === null) estado.reserva = null;
          return { status: "retry" as const, nextAttemptAt: null };
        }),
        noPrazo: vi.fn(async () => true),
        registrarAcao: vi.fn(async () => true),
        confirmacaoParaEquipe: vi.fn(async () => true),
        reservarEnvio: vi.fn(async (_id: string, lock: string): Promise<ResultadoDaReserva> => {
          if (estado.status !== "processing" || estado.lock !== lock) return "sem_vez";
          if (!estado.reserva || estado.reserva.token === lock) {
            estado.reserva = { token: lock, desde: estado.reserva?.desde ?? agora };
            return "reservado";
          }
          if (agora - estado.reserva.desde < JANELA_DO_ENVIO_EM_ANDAMENTO_S) return "em_andamento";
          estado.status = "dead";
          estado.lock = null;
          return "revisao";
        }),
        liberarEnvio: vi.fn(async (_id: string, lock: string) => {
          if (estado.lock !== lock || estado.reserva?.token !== lock) return false;
          estado.reserva = null;
          return true;
        }),
      } satisfies SofiaDispatchOutboxStore;
      return {
        store,
        estado,
        // a vez de 5 min vence (a tentativa caiu ou parou): o claim pode pegar de novo
        passar: (s: number) => {
          agora += s;
          if (estado.status === "processing") estado.status = "pending";
        },
      };
    }

    it.each([
      ["com dono (a tentativa 1 caiu depois do POST)", "vez-1"],
      ["sem dono (item antigo da migração)", null],
    ])(
      "reserva %s: a tentativa 2 não reenvia nem derruba a reserva; passada a janela, revisão",
      async (_caso, dono) => {
        centralLigadaMock.mockReturnValue(true);
        centralMock.mockResolvedValue({ mode: "accepted", statusCode: 202 });
        // a tentativa 1 reservou e fez o POST (o processo caiu antes de concluir);
        // no caso sem dono, a reserva veio da migração
        const fila = filaDoBanco(dono === null ? { token: null } : null);
        if (dono !== null) {
          const [linha] = await fila.store.claim();
          await expect(fila.store.reservarEnvio(linha.id, linha.lock_token)).resolves.toBe(
            "reservado",
          );
        }
        const posts = centralMock.mock.calls.length;
        const reservaDaTentativa1 = { ...fila.estado.reserva };

        // a tentativa 2, dentro da janela: em andamento
        fila.passar(300);
        await expect(processSofiaDispatchOutbox(fila.store)).resolves.toMatchObject({
          claimed: 1,
          retry: 1,
        });
        expect(centralMock.mock.calls.length).toBe(posts);
        expect(fila.store.liberarEnvio).not.toHaveBeenCalled();
        expect(fila.store.fail).not.toHaveBeenCalled();
        expect(fila.estado.reserva).toEqual(reservaDaTentativa1);

        // a tentativa 3, passada a janela: revisão, nunca outra entrega
        fila.passar(JANELA_DO_ENVIO_EM_ANDAMENTO_S);
        await expect(processSofiaDispatchOutbox(fila.store)).resolves.toMatchObject({
          claimed: 1,
          dead: 1,
        });
        expect(fila.estado.status).toBe("dead");
        expect(centralMock.mock.calls.length).toBe(posts);
        await expect(processSofiaDispatchOutbox(fila.store)).resolves.toMatchObject({ claimed: 0 });
        expect(centralMock.mock.calls.length).toBe(posts);
      },
    );

    it("reserva sem dono e a RPC da reserva falha: a falha não volta à fila e a reserva não cai", async () => {
      centralLigadaMock.mockReturnValue(true);
      centralMock.mockResolvedValue({ mode: "accepted", statusCode: 202 });
      const fila = filaDoBanco({ token: null });
      const reservaAntiga = { ...fila.estado.reserva };
      fila.store.reservarEnvio.mockRejectedValueOnce(new Error("timeout na RPC"));

      fila.passar(60);
      await expect(processSofiaDispatchOutbox(fila.store)).resolves.toMatchObject({
        claimed: 1,
        retry: 1,
      });
      // o fail faria o gatilho derrubar a reserva sem dono, e a próxima reservaria
      expect(fila.store.fail).not.toHaveBeenCalled();
      expect(fila.estado.reserva).toEqual(reservaAntiga);

      // a próxima, ainda na janela: em andamento; passada a janela: revisão
      fila.passar(120);
      await processSofiaDispatchOutbox(fila.store);
      fila.passar(JANELA_DO_ENVIO_EM_ANDAMENTO_S);
      await expect(processSofiaDispatchOutbox(fila.store)).resolves.toMatchObject({ dead: 1 });
      expect(fila.estado.status).toBe("dead");
      expect(centralMock).not.toHaveBeenCalled();
      expect(fila.store.fail).not.toHaveBeenCalled();
    });
  });
});
