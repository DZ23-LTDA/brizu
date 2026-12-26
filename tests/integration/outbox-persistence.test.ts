import { beforeEach, describe, expect, it, vi } from "vitest";
import { makeSupabaseMock } from "../setup/supabase-mock";

/*
 * Mock único do Supabase em modo estrito (correção 11): outbox_events e
 * dead_letter_events são tabelas de verdade e a reserva claim_outbox_events é
 * uma RPC registrada. Ao lado de cada evento da loja "tenant-a" há um evento
 * com o MESMO id de outra loja, para provar que o recibo só marca o da loja e
 * a linha ainda reservada (PROCESSING). O teste confere o que ficou gravado.
 */
const m = vi.hoisted(() => ({
  sb: null as null | ReturnType<typeof import("../setup/supabase-mock").makeSupabaseMock>,
  /** o que a reserva devolve; null = a reserva falha com `erroReserva` */
  reservados: [] as Array<Record<string, unknown>>,
  erroReserva: null as null | Record<string, unknown>,
}));
const telemetry = vi.hoisted(() => ({
  logEvent: vi.fn(),
  logError: vi.fn(),
  metricCounter: vi.fn(),
}));
vi.mock("@/integrations/supabase/client.server", () => ({
  get supabaseAdmin() {
    return m.sb;
  },
}));
vi.mock("@/lib/realtime/observability.server", () => ({
  ...telemetry,
  METRICS: { OUTBOX_PROCESSED: "processed", OUTBOX_RETRY: "retry", OUTBOX_DEAD_LETTER: "dead" },
}));

import {
  getOutboxStats,
  PRAZO_DO_EVENTO_MS,
  processOutboxBatch,
  registerChannelHandler,
} from "@/lib/realtime/outbox-consumer.server";
import { OutboxDeliveryUncertainError } from "@/lib/realtime/delivery-uncertain.server";
import {
  OutboxAdiarEntregaError,
  OutboxEstacionarError,
} from "@/lib/realtime/adiar-entrega.server";

type Linha = Record<string, unknown>;
const row = (id = "outbox-a", changes: Linha = {}): Linha => ({
  id,
  tenant_id: "tenant-a",
  event_id: `event-${id}`,
  event_type: "APPOINTMENT_CREATED",
  aggregate_id: "appointment-a",
  channel: "realtime",
  payload: {},
  attempt_count: 0,
  max_attempts: 5,
  status: "PROCESSING",
  claim_token: "vez-1",
  lease_expires_at: "2099-01-01T00:00:00Z",
  delivery_started_at: null,
  ...changes,
});
/** mesmo id, OUTRA loja: nunca pode ser marcado pelo recibo da tenant-a */
const deOutraLoja = (id = "outbox-a"): Linha =>
  row(id, { tenant_id: "tenant-b", event_id: `event-b-${id}` });

type Extra = Parameters<typeof makeSupabaseMock>[1];
/** `fila` = linhas de outbox_events; a reserva devolve `m.reservados` (ou falha) */
function montar(fila: Linha[], extra: Extra = {}) {
  m.sb = makeSupabaseMock(
    { outbox_events: fila, dead_letter_events: [] },
    {
      gravar: true,
      padroes: { dead_letter_events: { id: "dead-a" } },
      rpc: {
        claim_outbox_events: () =>
          m.erroReserva ? { data: null, error: m.erroReserva } : m.reservados,
        brizu_reconciliar_campanhas_whatsapp: () => 0,
      },
      ...extra,
    },
  );
}
const fila = () => m.sb!.tabelas.outbox_events!;
const daLoja = (id: string) => fila().find((l) => l.id === id && l.tenant_id === "tenant-a")!;
const mortos = () => m.sb!.tabelas.dead_letter_events!;
/** gravações do que aconteceu DEPOIS da marca de entrega começada */
const gravadoDepois = () =>
  m.sb!.chamadas.filter(
    (c) => c.operacao !== "select" && !("delivery_started_at" in (c.dados as Linha)),
  );
const RETOMADA = expect.objectContaining({
  dados: expect.objectContaining({ status: "PENDING", claim_token: null }),
});
const handler = vi.fn<Parameters<typeof registerChannelHandler>[1]>();

beforeEach(() => {
  vi.clearAllMocks();
  handler.mockReset().mockResolvedValue(undefined);
  registerChannelHandler("realtime", handler);
  registerChannelHandler("push", handler);
  m.erroReserva = null;
  m.reservados = [row()];
  montar([row(), deOutraLoja()]);
});

describe("outbox persistence acknowledgements", () => {
  it.each([0, 4])(
    "keeps uncertain provider delivery in PROCESSING at attempt %i without retry, delivery or dead-letter metrics",
    async (attempt) => {
      m.reservados = [row("outbox-a", { attempt_count: attempt })];
      montar([row("outbox-a", { attempt_count: attempt }), deOutraLoja()]);
      handler.mockRejectedValue(new OutboxDeliveryUncertainError("google_receipt_failed"));
      await expect(processOutboxBatch()).rejects.toThrow("outbox_batch_persistence_failed");
      expect(handler).toHaveBeenCalledOnce();
      // só a retomada (que não achou nada) e a marca: a linha segue reservada para a reconciliação
      expect(gravadoDepois()).toEqual([RETOMADA]);
      expect(daLoja("outbox-a").status).toBe("PROCESSING");
      expect(mortos()).toEqual([]);
      expect(telemetry.metricCounter).not.toHaveBeenCalled();
      expect(telemetry.logError).toHaveBeenCalledWith(
        "outbox_reconciliation_required",
        expect.any(Error),
        expect.objectContaining({ event_id: "event-outbox-a", reason: "google_receipt_failed" }),
      );
    },
  );

  it("propagates a claim failure without invoking a delivery handler", async () => {
    m.erroReserva = { message: "unavailable" };
    await expect(processOutboxBatch()).rejects.toThrow("outbox_claim_persistence_failed");
    expect(handler).not.toHaveBeenCalled();
    expect(m.sb!.chamadas).toEqual([RETOMADA]);
  });

  it("registers the database error code when the claim fails (diagnosable in the log)", async () => {
    m.erroReserva = {
      code: "PGRST202",
      message: "Could not find the function public.claim_outbox_events",
      hint: null,
    };
    await expect(processOutboxBatch()).rejects.toThrow("outbox_claim_persistence_failed");
    expect(telemetry.logError).toHaveBeenCalledWith("outbox_claim_failed", undefined, {
      code: "PGRST202",
      db_message: "Could not find the function public.claim_outbox_events",
      hint: undefined,
    });
  });

  it("transport failure without a code keeps the client message (API down is visible)", async () => {
    m.erroReserva = { code: "", message: "TypeError: fetch failed", hint: "" };
    await expect(processOutboxBatch()).rejects.toThrow("outbox_claim_persistence_failed");
    expect(telemetry.logError).toHaveBeenCalledWith("outbox_claim_failed", undefined, {
      code: "sem_codigo",
      db_message: "TypeError: fetch failed",
      hint: undefined,
    });
  });

  it("logs only the code when the database message may carry row values", async () => {
    m.erroReserva = {
      code: "23505",
      message: "duplicate key value violates unique constraint; Key (id)=(valor-qualquer)",
      hint: "detalhe com valor",
    };
    await expect(processOutboxBatch()).rejects.toThrow("outbox_claim_persistence_failed");
    expect(telemetry.logError).toHaveBeenCalledWith("outbox_claim_failed", undefined, {
      code: "23505",
      db_message: undefined,
      hint: undefined,
    });
  });

  it("acknowledges delivery only for the claimed tenant and PROCESSING row", async () => {
    await expect(processOutboxBatch()).resolves.toBe(1);
    expect(handler).toHaveBeenCalledOnce();
    expect(daLoja("outbox-a").status).toBe("DELIVERED");
    // o evento de mesmo id da OUTRA loja segue intocado
    expect(fila().find((l) => l.tenant_id === "tenant-b")).toEqual(deOutraLoja());
    expect(telemetry.metricCounter).toHaveBeenCalledWith("processed", 1);
  });

  it("does not turn a failed delivery acknowledgement into a resend (database error)", async () => {
    const erros: Record<string, { message: string }> = {};
    montar([row(), deOutraLoja()], { erros });
    // o banco cai depois da entrega: só o recibo falha
    handler.mockImplementation(async () => {
      erros["outbox_events.update"] = { message: "connection lost" };
    });
    await expect(processOutboxBatch()).rejects.toThrow("outbox_batch_persistence_failed");
    expect(handler).toHaveBeenCalledOnce();
    expect(daLoja("outbox-a").status).toBe("PROCESSING");
    expect(telemetry.metricCounter).not.toHaveBeenCalled();
    expect(telemetry.logEvent).not.toHaveBeenCalledWith("outbox_delivered", expect.anything());
    expect(telemetry.logError).toHaveBeenCalledWith(
      "outbox_reconciliation_required",
      expect.any(Error),
      expect.objectContaining({ event_id: "event-outbox-a" }),
    );
  });

  it("does not turn an acknowledgement that found no reserved row into a resend", async () => {
    // outro processo tira a linha de PROCESSING durante a entrega: o recibo não acha nada
    handler.mockImplementation(async () => {
      daLoja("outbox-a").status = "DELIVERED";
    });
    await expect(processOutboxBatch()).rejects.toThrow("outbox_batch_persistence_failed");
    expect(handler).toHaveBeenCalledOnce();
    // a linha continua entregue: nada a reabre para PENDING (que causaria reenvio)
    expect(daLoja("outbox-a").status).toBe("DELIVERED");
    expect(telemetry.metricCounter).not.toHaveBeenCalled();
    expect(telemetry.logError).toHaveBeenCalledWith(
      "outbox_reconciliation_required",
      expect.any(Error),
      expect.objectContaining({ event_id: "event-outbox-a" }),
    );
  });

  it("finishes the other claimed rows before rejecting a partly persisted batch", async () => {
    // a 1ª linha sai de PROCESSING durante a entrega (recibo não acha nada); a 2ª está reservada
    m.reservados = [row(), row("outbox-b")];
    montar([row(), row("outbox-b"), deOutraLoja("outbox-b")]);
    handler.mockImplementationOnce(async () => {
      daLoja("outbox-a").status = "DELIVERED";
    });
    await expect(processOutboxBatch()).rejects.toThrow("outbox_batch_persistence_failed");
    expect(handler).toHaveBeenCalledTimes(2);
    expect(daLoja("outbox-b").status).toBe("DELIVERED");
    expect(fila().find((l) => l.id === "outbox-b" && l.tenant_id === "tenant-b")!.status).toBe(
      "PROCESSING",
    );
    expect(telemetry.metricCounter).toHaveBeenCalledTimes(1);
  });

  it("schedules retry with backoff after a handler failure and confirmed write", async () => {
    handler.mockRejectedValue(new Error("provider unavailable"));
    const started = Date.now();
    await expect(processOutboxBatch()).resolves.toBe(1);
    expect(daLoja("outbox-a")).toMatchObject({
      status: "PENDING",
      attempt_count: 1,
      last_error: "provider unavailable",
    });
    expect(Date.parse(String(daLoja("outbox-a").next_attempt_at))).toBeGreaterThanOrEqual(
      started + 1000,
    );
    expect(fila().find((l) => l.tenant_id === "tenant-b")).toEqual(deOutraLoja());
    expect(telemetry.metricCounter).toHaveBeenCalledWith("retry", 1);
    expect(telemetry.metricCounter).not.toHaveBeenCalledWith("processed", 1);
  });

  it.each([
    ["push_not_configured: VAPID ausente — evento não entregue"],
    ["google_upsert_failed:appointment_not_found"],
    ["google_upsert_failed:no_token"],
  ])(
    "erro permanente (%s): vai para a dead-letter com o motivo, sem nova tentativa",
    async (mensagem) => {
      handler.mockRejectedValue(new Error(mensagem));
      await expect(processOutboxBatch()).resolves.toBe(1);
      expect(daLoja("outbox-a")).toMatchObject({
        status: "DEAD_LETTER",
        attempt_count: 0,
        last_error: expect.stringContaining("permanente: "),
      });
      expect(daLoja("outbox-a").next_attempt_at ?? null).toBeNull();
      expect(mortos()).toHaveLength(1);
      expect(fila().find((l) => l.tenant_id === "tenant-b")).toEqual(deOutraLoja());
      expect(telemetry.metricCounter).toHaveBeenCalledWith("dead", 1);
      expect(telemetry.metricCounter).not.toHaveBeenCalledWith("retry", 1);
    },
  );

  it("erro permanente depois de tentativas e com próxima tentativa agendada: terminal, sem próxima tentativa", async () => {
    const futuro = new Date(Date.now() + 60_000).toISOString();
    m.reservados = [row("outbox-a", { attempt_count: 3, next_attempt_at: futuro })];
    montar([row("outbox-a", { attempt_count: 3, next_attempt_at: futuro }), deOutraLoja()]);
    handler.mockRejectedValue(new Error("push_not_configured"));
    await expect(processOutboxBatch()).resolves.toBe(1);
    expect(daLoja("outbox-a")).toMatchObject({
      status: "DEAD_LETTER",
      attempt_count: 3,
      last_error: expect.stringContaining("permanente: push_not_configured"),
    });
    expect(daLoja("outbox-a").next_attempt_at).toBeNull();
    expect(mortos()).toHaveLength(1);
  });

  it("respeita o prazo de quem adiou: conta a tentativa, mas não tenta antes do atraso mínimo", async () => {
    handler.mockRejectedValue(new OutboxAdiarEntregaError("reserva_ocupada", 65_000));
    const started = Date.now();
    await expect(processOutboxBatch()).resolves.toBe(1);
    expect(daLoja("outbox-a")).toMatchObject({ status: "PENDING", attempt_count: 1 });
    // backoff normal seria ~1 s: aqui só depois de a reserva (60 s) vencer
    expect(Date.parse(String(daLoja("outbox-a").next_attempt_at))).toBeGreaterThanOrEqual(
      started + 65_000,
    );
    expect(mortos()).toEqual([]);
  });

  it("reconcilia as campanhas presas antes de reservar o lote; falha nisso não para o lote", async () => {
    await expect(processOutboxBatch()).resolves.toBe(1);
    const nomes = m.sb!.chamadasRpc.map((c) => c.nome);
    expect(nomes.indexOf("brizu_reconciliar_campanhas_whatsapp")).toBeLessThan(
      nomes.indexOf("claim_outbox_events"),
    );
    montar([row(), deOutraLoja()], {
      rpc: {
        claim_outbox_events: () => m.reservados,
        brizu_reconciliar_campanhas_whatsapp: () => ({ data: null, error: { message: "fora" } }),
      },
    });
    await expect(processOutboxBatch()).resolves.toBe(1);
    expect(daLoja("outbox-a").status).toBe("DELIVERED");
  });

  it("repassa ao handler o claim_token da reserva (as RPCs de campanha o exigem)", async () => {
    m.reservados = [row("outbox-a", { claim_token: "claim-a" })];
    montar([row("outbox-a", { claim_token: "claim-a" }), deOutraLoja()]);
    await expect(processOutboxBatch()).resolves.toBe(1);
    expect(handler).toHaveBeenCalledWith(expect.objectContaining({ claim_token: "claim-a" }));
  });

  it.each([0, 4])(
    "estacionar não gasta tentativa nem vira falha ou entrega (tentativa %i)",
    async (tentativa) => {
      m.reservados = [row("outbox-a", { attempt_count: tentativa })];
      montar([row("outbox-a", { attempt_count: tentativa }), deOutraLoja()]);
      handler.mockRejectedValue(
        new OutboxEstacionarError("whatsapp_campaign_consumer_not_active", 3_600_000),
      );
      const antes = Date.now();
      await expect(processOutboxBatch()).resolves.toBe(1);
      expect(daLoja("outbox-a")).toMatchObject({
        status: "PENDING",
        attempt_count: tentativa,
        last_error: "whatsapp_campaign_consumer_not_active",
      });
      expect(Date.parse(String(daLoja("outbox-a").next_attempt_at))).toBeGreaterThanOrEqual(
        antes + 3_600_000,
      );
      expect(mortos()).toEqual([]);
      // a linha da outra loja com o mesmo id não muda
      expect(fila().find((l) => l.tenant_id === "tenant-b")!.status).toBe("PROCESSING");
    },
  );

  it("adiar não é para sempre: na última tentativa o evento vai para a lista de falhas", async () => {
    m.reservados = [row("outbox-a", { attempt_count: 4 })];
    montar([row("outbox-a", { attempt_count: 4 }), deOutraLoja()]);
    handler.mockRejectedValue(new OutboxAdiarEntregaError("reserva_ocupada", 65_000));
    await expect(processOutboxBatch()).resolves.toBe(1);
    expect(daLoja("outbox-a")).toMatchObject({ status: "DEAD_LETTER", attempt_count: 5 });
    expect(mortos()).toHaveLength(1);
  });

  it("does not announce a retry whose write failed", async () => {
    const erros: Record<string, { message: string }> = {};
    montar([row(), deOutraLoja()], { erros });
    handler.mockImplementation(async () => {
      erros["outbox_events.update"] = { message: "database unavailable" };
      throw new Error("provider unavailable");
    });
    await expect(processOutboxBatch()).rejects.toThrow("outbox_batch_persistence_failed");
    expect(daLoja("outbox-a").status).toBe("PROCESSING");
    expect(telemetry.metricCounter).not.toHaveBeenCalled();
    expect(telemetry.logEvent).not.toHaveBeenCalledWith(
      "outbox_retry_scheduled",
      expect.anything(),
    );
  });

  it.each(["realtime", "push"])(
    "keeps the claim unresolved when dead-letter insertion fails (%s)",
    async (channel) => {
      m.reservados = [row("outbox-a", { channel, attempt_count: 4 })];
      montar([row("outbox-a", { channel, attempt_count: 4 }), deOutraLoja()], {
        erros: { "dead_letter_events.insert": { message: "database unavailable" } },
      });
      handler.mockRejectedValue(new Error("permanent failure"));
      await expect(processOutboxBatch()).rejects.toThrow("outbox_batch_persistence_failed");
      // sem o registro na fila de mortos, a linha NÃO vira terminal
      expect(daLoja("outbox-a").status).toBe("PROCESSING");
      expect(gravadoDepois().filter((c) => c.tabela === "outbox_events")).toEqual([RETOMADA]);
      expect(telemetry.metricCounter).not.toHaveBeenCalled();
    },
  );

  it("treats a dead-letter insert that confirms nothing as unsaved (empty ACK)", async () => {
    m.reservados = [row("outbox-a", { attempt_count: 4 })];
    montar([row("outbox-a", { attempt_count: 4 }), deOutraLoja()], {
      vazios: ["dead_letter_events.insert"],
    });
    handler.mockRejectedValue(new Error("permanent failure"));
    await expect(processOutboxBatch()).rejects.toThrow("outbox_batch_persistence_failed");
    expect(daLoja("outbox-a").status).toBe("PROCESSING");
    expect(telemetry.metricCounter).not.toHaveBeenCalled();
  });

  it("requires both dead-letter receipt and terminal state acknowledgement", async () => {
    m.reservados = [row("outbox-a", { attempt_count: 4 })];
    const erros: Record<string, { message: string }> = {};
    montar([row("outbox-a", { attempt_count: 4 }), deOutraLoja()], { erros });
    handler.mockImplementation(async () => {
      erros["outbox_events.update"] = { message: "database unavailable" };
      throw new Error("permanent failure");
    });
    await expect(processOutboxBatch()).rejects.toThrow("outbox_batch_persistence_failed");
    // a fila de mortos recebeu, mas o estado terminal não gravou: sem métrica
    expect(mortos()).toHaveLength(1);
    expect(daLoja("outbox-a").status).toBe("PROCESSING");
    expect(telemetry.metricCounter).not.toHaveBeenCalled();
  });

  it("confirms a terminal failure only after saving both records", async () => {
    m.reservados = [row("outbox-a", { attempt_count: 4 })];
    montar([row("outbox-a", { attempt_count: 4 }), deOutraLoja()]);
    handler.mockRejectedValue(new Error("permanent failure"));
    await expect(processOutboxBatch()).resolves.toBe(1);
    expect(mortos()).toEqual([expect.objectContaining({ id: "dead-a" })]);
    expect(daLoja("outbox-a")).toMatchObject({ status: "DEAD_LETTER", attempt_count: 5 });
    expect(fila().find((l) => l.tenant_id === "tenant-b")).toEqual(deOutraLoja());
    expect(telemetry.metricCounter).toHaveBeenCalledWith("dead", 1);
  });
});

describe("outbox health counts", () => {
  const contagens = (): Linha[] => [
    row("p1", { status: "PENDING" }),
    row("p2", { status: "PENDING" }),
    row("f1", { status: "FAILED" }),
    row("f2", { status: "FAILED" }),
    row("f3", { status: "FAILED" }),
  ];

  /**
   * Sobrescreve só a N-ª consulta de contagem, na ordem em que getOutboxStats
   * as faz (0 pending, 1 processing, 2 failed, 3 dead_letter); as outras leem
   * as linhas de verdade.
   */
  function respostaNaConsulta(pos: number, resposta: Record<string, unknown>) {
    const sb = m.sb!;
    const from = sb.from.bind(sb);
    let n = -1;
    /** qual consulta foi interceptada: tabela + status filtrado (ou nenhum) */
    const alvo = { tabela: "", status: null as unknown };
    type Q = Record<string, unknown> & { eq?: (...a: unknown[]) => unknown };
    const marcar = (q: Q): Q => {
      q.then = (ok: (v: unknown) => unknown) => Promise.resolve(resposta).then(ok);
      const eq = q.eq;
      if (typeof eq === "function")
        q.eq = (...a: unknown[]) => {
          if (a[0] === "status") alvo.status = a[1];
          return marcar(eq.apply(q, a) as Q);
        };
      return q;
    };
    sb.from = ((t: string) => {
      const b = from(t) as unknown as Record<string, (...a: unknown[]) => unknown>;
      const select = b.select!.bind(b);
      b.select = (...a: unknown[]) => {
        const q = select(...a) as Q;
        n += 1;
        if (n !== pos) return q;
        alvo.tabela = t;
        return marcar(q);
      };
      return b;
    }) as typeof sb.from;
    return alvo;
  }

  it.each([
    [0, "pending", "outbox_events", "PENDING"],
    [1, "processing", "outbox_events", "PROCESSING"],
    [2, "failed", "outbox_events", "FAILED"],
    [3, "dead_letter", "dead_letter_events", null],
  ])(
    "rejects when count #%i (%s) fails or comes back empty, instead of reporting zero",
    async (pos, _nome, tabela, status) => {
      for (const resposta of [
        { data: null, count: null, error: { message: "unavailable" } },
        { data: null, count: null, error: null },
      ]) {
        montar(contagens());
        const alvo = respostaNaConsulta(pos, resposta);
        await expect(getOutboxStats()).rejects.toThrow("outbox_stats_unavailable");
        // a falha caiu na consulta certa (se a ordem mudar, o teste avisa)
        expect(alvo).toEqual({ tabela, status });
      }
    },
  );

  it("rejects unavailable statistics on a real database error (not an injected response)", async () => {
    montar(contagens(), { erros: { "dead_letter_events.select": { message: "unavailable" } } });
    await expect(getOutboxStats()).rejects.toThrow("outbox_stats_unavailable");
  });

  it("returns confirmed zero and nonzero counts from the real rows", async () => {
    montar(contagens());
    m.sb!.tabelas.dead_letter_events!.push({ id: "dead-1" });
    await expect(getOutboxStats()).resolves.toEqual({
      pending: 2,
      processing: 0,
      failed: 3,
      dead_letter: 1,
    });
  });
});

describe("um destino mudo ou um processador que caiu não prendem a fila", () => {
  it("entrega que nunca responde termina no prazo, fica para reconciliar, e o evento seguinte sai", async () => {
    m.reservados = [row("mudo"), row("seguinte")];
    montar([row("mudo"), row("seguinte")]);
    handler.mockImplementationOnce(() => new Promise(() => {}));
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      const lote = expect(processOutboxBatch()).rejects.toThrow("outbox_batch_persistence_failed");
      await vi.advanceTimersByTimeAsync(PRAZO_DO_EVENTO_MS);
      await lote;
    } finally {
      vi.useRealTimers();
    }
    expect(daLoja("seguinte").status).toBe("DELIVERED");
    // pode ter chegado: não volta sozinho para a fila
    expect(daLoja("mudo")).toMatchObject({ status: "PROCESSING" });
    expect(daLoja("mudo").delivery_started_at).not.toBeNull();
  });

  it("reserva vencida volta à fila só se a entrega não começou", async () => {
    const vencida = { lease_expires_at: "2020-01-01T00:00:00Z" };
    m.reservados = [];
    montar([
      row("nao-comecou", vencida),
      row("comecou", { ...vencida, delivery_started_at: "2020-01-01T00:00:00Z" }),
      row("em-dia"),
      row("campanha", { ...vencida, event_type: "WHATSAPP_CAMPAIGN_RECIPIENT_REQUESTED" }),
    ]);
    await processOutboxBatch();
    expect(daLoja("nao-comecou")).toMatchObject({ status: "PENDING", claim_token: null });
    for (const id of ["comecou", "em-dia", "campanha"])
      expect(daLoja(id).status).toBe("PROCESSING");
  });

  it("linha que já é de outra reserva: não entrega (sem mensagem em dobro)", async () => {
    m.reservados = [row()];
    montar([row("outbox-a", { claim_token: "vez-2" })]);
    await processOutboxBatch();
    expect(handler).not.toHaveBeenCalled();
    expect(daLoja("outbox-a")).toMatchObject({ status: "PROCESSING", claim_token: "vez-2" });
  });

  it("sem conseguir gravar a marca, não entrega: a linha volta quando a reserva vencer", async () => {
    montar([row()], { erros: { "outbox_events.update": { message: "fora do ar" } } });
    await expect(processOutboxBatch()).rejects.toThrow("outbox_batch_persistence_failed");
    expect(handler).not.toHaveBeenCalled();
    expect(daLoja("outbox-a")).toMatchObject({ status: "PROCESSING", delivery_started_at: null });
  });

  it("nova tentativa volta à fila sem a marca de entrega começada", async () => {
    handler.mockRejectedValueOnce(new Error("rede fora"));
    await processOutboxBatch();
    expect(daLoja("outbox-a")).toMatchObject({ status: "PENDING", delivery_started_at: null });
  });
});
