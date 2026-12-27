/**
 * Resposta humana pelo WhatsApp por COMPORTAMENTO (correção 11), do clique ao
 * recibo: a inbox só enfileira (RPC enqueue_whatsapp_reply), o consumidor do
 * outbox entrega pelo handler do canal e a mensagem só vira "sent" com o recibo
 * do provedor; falha terminal aparece como "failed". Usa o consumidor e os
 * handlers REAIS com o banco simulado (mock único). Substitui as asserções de
 * texto de tests/unit/whatsapp-human-operations.test.ts sobre
 * whatsapp-inbox.functions.ts, channel-handlers.server.ts e outbox-consumer.server.ts.
 */
import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { makeSupabaseMock } from "../setup/supabase-mock";

const estado = vi.hoisted(() => ({
  sb: null as null | ReturnType<typeof import("../setup/supabase-mock").makeSupabaseMock>,
  sendText: vi.fn(),
  lote: [] as Array<Record<string, unknown>>,
}));

vi.mock("@tanstack/react-start", () => ({
  createServerFn: () => {
    let validar: (d: unknown) => unknown = (d) => d;
    let middlewares: unknown[] = [];
    const b = {
      middleware: (m: unknown[]) => {
        middlewares = m;
        return b;
      },
      validator: (v: (d: unknown) => unknown) => {
        validar = v;
        return b;
      },
      handler: (h: (a: { data: unknown; context: unknown }) => unknown) =>
        Object.assign(
          async (a: { data: unknown; context: unknown }) =>
            h({ data: validar(a.data), context: a.context }),
          { middlewares },
        ),
    };
    return b;
  },
}));
vi.mock("@/integrations/supabase/auth-middleware", () => ({
  requireSupabaseAuth: {},
  requireSupabaseAuthOuSuporte: {},
}));
vi.mock("@/lib/infra/rate-limit.server", () => ({
  checkRateLimit: async () => ({ allowed: true }),
}));
vi.mock("@/integrations/supabase/client.server", () => ({
  get supabaseAdmin() {
    return estado.sb;
  },
}));
vi.mock("@/lib/atendimento/whatsapp-hub.server", () => ({
  sendText: (...a: unknown[]) => estado.sendText(...a),
}));
vi.mock("@/lib/realtime/observability.server", () => ({
  logEvent: vi.fn(),
  logError: vi.fn(),
  metricCounter: vi.fn(),
  METRICS: new Proxy({}, { get: (_t, k) => String(k) }),
}));

import { AVISOS_DE_ENVIO } from "@/lib/atendimento/aviso-de-envio";
import { sendWhatsAppReply } from "@/lib/atendimento/whatsapp-inbox.functions";
import { comCodigoEscondido } from "@/lib/link-do-horario.server";
import { processOutboxBatch } from "@/lib/realtime/outbox-consumer.server";
import { AVISO_DE_ENVIO_PERMANENTE } from "@/lib/realtime/erro-permanente";
import "@/lib/realtime/channel-handlers.server";

const LOJA = "3a674076-695b-4c1c-8350-96920ad25824";
const CONVERSA = "16b8b789-17de-461b-b6a2-b6e4e5b5e52b";
const MENSAGEM = "0b8a6f7e-1c2d-4e5f-8a9b-0c1d2e3f4a5b";

function evento(parcial: Record<string, unknown> = {}) {
  return {
    id: "outbox-1",
    tenant_id: LOJA,
    event_id: "evento-1",
    event_type: "WHATSAPP_REPLY_REQUESTED",
    aggregate_id: MENSAGEM,
    channel: "whatsapp",
    payload: {
      shop_id: LOJA,
      conversation_id: CONVERSA,
      message_id: MENSAGEM,
      to: "+5511999999999",
      text: "Olá!",
    },
    attempt_count: 0,
    max_attempts: 5,
    claim_token: "vez-1",
    ...parcial,
  };
}

function montar(statusMensagem = "queued", erros = {}) {
  estado.lote = [evento()];
  estado.sb = makeSupabaseMock(
    {
      whatsapp_messages: [
        {
          id: MENSAGEM,
          conversation_id: CONVERSA,
          shop_id: LOJA,
          direction: "outbound",
          body: "Olá!",
          status: statusMensagem,
          external_id: null,
          error: null,
        },
      ],
      whatsapp_conversations: [{ id: CONVERSA, shop_id: LOJA, phone: "+5511999999999" }],
      outbox_events: [
        {
          id: "outbox-1",
          tenant_id: LOJA,
          status: "PROCESSING",
          claim_token: "vez-1",
          delivery_started_at: null,
        },
      ],
      whatsapp_message_logs: [],
      dead_letter_events: [],
    },
    {
      gravar: true,
      erros,
      rpc: {
        claim_outbox_events: () => estado.lote.splice(0),
        brizu_reconciliar_campanhas_whatsapp: () => 0,
      },
    },
  );
  return estado.sb;
}
const mensagem = () => estado.sb!.tabelas.whatsapp_messages![0]!;
const outbox = () => estado.sb!.tabelas.outbox_events![0]!;

beforeEach(() => {
  estado.sendText.mockReset().mockResolvedValue({ status: "sent", id: "wamid-1" });
});

describe("inbox: o clique só enfileira", () => {
  it("grava mensagem + evento + outbox numa RPC só (idempotente pelo id do cliente)", async () => {
    const usuario = makeSupabaseMock(
      {
        whatsapp_conversations: [{ id: CONVERSA, shop_id: LOJA }],
        whatsapp_messages: [
          { id: MENSAGEM, conversation_id: CONVERSA, shop_id: LOJA, status: "queued" },
        ],
      },
      { rpc: { enqueue_whatsapp_reply: () => null, is_shop_staff: () => true } },
    );
    const r = await (
      sendWhatsAppReply as unknown as (a: unknown) => Promise<Record<string, unknown>>
    )({
      data: { conversationId: CONVERSA, shopId: LOJA, clientRequestId: MENSAGEM, body: "Olá!" },
      context: { supabase: usuario, userId: "user-1" },
    });
    expect(usuario.chamadasRpc).toEqual([
      { nome: "is_shop_staff", args: { _shop_id: LOJA, _user_id: "user-1" } },
      {
        nome: "enqueue_whatsapp_reply",
        args: {
          _conversation_id: CONVERSA,
          _message_id: MENSAGEM,
          _body: "Olá!",
          _template_id: null,
        },
      },
    ]);
    expect(r).toMatchObject({ ok: true, queued: true, message: { status: "queued" } });
    // nada sai para o provedor dentro do pedido
    expect(estado.sendText).not.toHaveBeenCalled();
    // e nada é gravado direto: a RPC é a única escrita (só leituras além dela)
    expect(usuario.chamadas.filter((c) => c.operacao !== "select")).toEqual([]);
  });

  it("RPC recusou (ex.: conversa de outro atendente): erro, nada enfileirado", async () => {
    const usuario = makeSupabaseMock(
      { whatsapp_conversations: [{ id: CONVERSA, shop_id: LOJA }] },
      {
        rpc: {
          enqueue_whatsapp_reply: () => ({
            data: null,
            error: { message: "conversation is assigned to another user" },
          }),
          is_shop_staff: () => true,
        },
      },
    );
    await expect(
      (sendWhatsAppReply as unknown as (a: unknown) => Promise<unknown>)({
        data: { conversationId: CONVERSA, shopId: LOJA, clientRequestId: MENSAGEM, body: "Olá!" },
        context: { supabase: usuario, userId: "user-1" },
      }),
    ).rejects.toThrow("conversation is assigned to another user");
    // recusada: a RPC foi a única tentativa; nada gravado direto, nada enviado
    expect(usuario.chamadasRpc.map((c) => c.nome)).toEqual([
      "is_shop_staff",
      "enqueue_whatsapp_reply",
    ]);
    expect(usuario.chamadas.filter((c) => c.operacao !== "select")).toEqual([]);
    expect(estado.sendText).not.toHaveBeenCalled();
  });
});

describe("a mensagem já foi reenviada", () => {
  it.each([
    ["por outra pessoa", "user-2", "Esta mensagem já foi reenviada por outra pessoa da equipe."],
    ["pela própria pessoa", "user-1", "Esta mensagem já foi reenviada."],
    ["por quem não dá para saber", null, "Esta mensagem já foi reenviada."],
  ])("%s", async (_caso, sent_by, frase) => {
    const usuario = makeSupabaseMock(
      {
        whatsapp_conversations: [{ id: CONVERSA, shop_id: LOJA }],
        whatsapp_messages: [
          { id: MENSAGEM, conversation_id: CONVERSA, shop_id: LOJA, sent_by, body: "Olá!" },
        ],
      },
      {
        rpc: {
          enqueue_whatsapp_reply: () => ({
            data: null,
            error: { code: "23505", message: "idempotency key conflict" },
          }),
          is_shop_staff: () => true,
        },
      },
    );
    await expect(
      (sendWhatsAppReply as unknown as (a: unknown) => Promise<unknown>)({
        data: { conversationId: CONVERSA, shopId: LOJA, clientRequestId: MENSAGEM, body: "Olá!" },
        context: { supabase: usuario, userId: "user-1" },
      }),
    ).rejects.toThrow(new Error(frase));
  });
});

describe("outbox: entrega com recibo", () => {
  it("só marca 'sent' com o recibo do provedor, sem retry interno do transporte", async () => {
    montar();
    await expect(processOutboxBatch()).resolves.toBe(1);
    expect(estado.sendText).toHaveBeenCalledWith({
      to: "+5511999999999",
      text: "Olá!",
      shopId: LOJA,
      externalId: "evento-1",
      deliveryRetries: 0,
      finalidade: { tipo: "resposta" },
    });
    expect(mensagem()).toMatchObject({ status: "sent", external_id: "wamid-1", error: null });
    expect(outbox()).toMatchObject({ status: "DELIVERED" });
    expect(estado.sb!.tabelas.whatsapp_message_logs).toEqual([
      expect.objectContaining({ message_id: MENSAGEM, external_id: "wamid-1", source: "outbox" }),
    ]);
  });

  it("destino trocado no evento: vai para o telefone da conversa", async () => {
    montar();
    const original = evento();
    estado.lote = [{ ...original, payload: { ...original.payload, to: "+5511888888888" } }];
    await expect(processOutboxBatch()).resolves.toBe(1);
    expect(estado.sendText).toHaveBeenCalledTimes(1);
    expect(estado.sendText).toHaveBeenCalledWith(expect.objectContaining({ to: "+5511999999999" }));
  });

  it("texto trocado no evento: não envia nem tenta de novo, e a mensagem aparece como falha", async () => {
    montar();
    const original = evento();
    estado.lote = [{ ...original, payload: { ...original.payload, text: "golpe" } }];
    await processOutboxBatch();
    expect(estado.sendText).not.toHaveBeenCalled();
    const motivo = expect.stringContaining("whatsapp_reply_text_mismatch");
    expect(outbox()).toMatchObject({ status: "DEAD_LETTER", last_error: motivo });
    expect(mensagem()).toMatchObject({ status: "failed", error: AVISO_DE_ENVIO_PERMANENTE });
  });

  it("texto só com tabulação e quebra de linha: não envia nem gasta outra tentativa", async () => {
    montar();
    mensagem().body = "\t\n";
    const original = evento();
    estado.lote = [{ ...original, payload: { ...original.payload, text: "\t\n" } }];
    await processOutboxBatch();
    expect(estado.sendText).not.toHaveBeenCalled();
    const motivo = expect.stringContaining("whatsapp_reply_payload_invalid");
    expect(outbox()).toMatchObject({ status: "DEAD_LETTER", last_error: motivo });
    expect(mensagem()).toMatchObject({ status: "failed", error: AVISO_DE_ENVIO_PERMANENTE });
  });

  it("link do horário: a mensagem guarda o código escondido e o cliente recebe o link inteiro", async () => {
    montar();
    const texto = "Seu horário: https://brizu.test/horario#t=Abc_1-9 até já";
    mensagem().body = "Seu horário: https://brizu.test/horario#t=… até já";
    const original = evento();
    estado.lote = [{ ...original, payload: { ...original.payload, text: texto } }];
    await expect(processOutboxBatch()).resolves.toBe(1);
    expect(estado.sendText).toHaveBeenCalledWith(expect.objectContaining({ text: texto }));
  });

  it("o código é escondido aqui como o gatilho do banco esconde", () => {
    const sql = readFileSync(
      "supabase/migrations/20261124002540_brizu_link_do_horario.sql",
      "utf8",
    );
    expect(sql).toContain(
      String.raw`NEW.body := regexp_replace(NEW.body, '(/horario#t=)[A-Za-z0-9_-]+', '\1…', 'g')`,
    );
    expect(comCodigoEscondido("a /horario#t=x_-9, b /horario#t=Y c")).toBe(
      "a /horario#t=…, b /horario#t=… c",
    );
  });

  it("conversa que não é do estabelecimento do evento: não envia nem tenta de novo", async () => {
    montar();
    estado.sb!.tabelas.whatsapp_conversations![0]!.shop_id = "outra-loja";
    await processOutboxBatch();
    expect(estado.sendText).not.toHaveBeenCalled();
    const motivo = expect.stringContaining("whatsapp_conversation_not_found");
    expect(outbox()).toMatchObject({ status: "DEAD_LETTER", last_error: motivo });
    expect(mensagem()).toMatchObject({ status: "failed", error: AVISO_DE_ENVIO_PERMANENTE });
  });

  it("falha passageira ao ler a conversa: volta à fila, e a mensagem não vira falha", async () => {
    montar("queued", { "whatsapp_conversations.select": { message: "caiu" } });
    await processOutboxBatch();
    expect(estado.sendText).not.toHaveBeenCalled();
    expect(outbox()).toMatchObject({
      status: "PENDING",
      last_error: "whatsapp_conversation_read_failed",
    });
    expect(mensagem()).toMatchObject({ status: "queued" });
  });

  it.each(["sent", "delivered", "read"])("mensagem %s: não reenvia", async (status) => {
    montar(status);
    await expect(processOutboxBatch()).resolves.toBe(1);
    expect(estado.sendText).not.toHaveBeenCalled();
    // controle positivo: o evento foi consumido e concluído
    expect(estado.sb!.chamadasRpc.map((c) => c.nome)).toEqual([
      "brizu_reconciliar_campanhas_whatsapp",
      "claim_outbox_events",
    ]);
    expect(outbox()).toMatchObject({ status: "DELIVERED" });
  });

  it("provedor sem recibo: entrega incerta, fica em PROCESSING e a mensagem segue na fila", async () => {
    estado.sendText.mockResolvedValue({ status: "queued", id: null });
    montar();
    await expect(processOutboxBatch()).rejects.toThrow("outbox_batch_persistence_failed");
    expect(outbox()).toMatchObject({ status: "PROCESSING" });
    expect(mensagem()).toMatchObject({
      status: "queued",
      error: "delivery_confirmation_pending:whatsapp_delivery_receipt_missing",
    });
  });

  it("enviou mas não gravou o recibo: incerto (nunca reenvia)", async () => {
    montar("queued", { "whatsapp_messages.update": { message: "caiu" } });
    await expect(processOutboxBatch()).rejects.toThrow("outbox_batch_persistence_failed");
    expect(estado.sendText).toHaveBeenCalledTimes(1);
    expect(outbox()).toMatchObject({ status: "PROCESSING" });
  });

  it("evento de outra loja (escopo trocado) não envia", async () => {
    montar();
    estado.lote = [evento({ tenant_id: "outra-loja" })];
    (outbox() as Record<string, unknown>).tenant_id = "outra-loja";
    await processOutboxBatch();
    expect(estado.sendText).not.toHaveBeenCalled();
    expect(outbox()).toMatchObject({ status: "PENDING", last_error: "outbox_shop_scope_mismatch" });
  });

  it("falha terminal (última tentativa): a equipe lê a frase, e o código fica na fila", async () => {
    estado.sendText.mockRejectedValue(
      new Error("whatsapp_evolution_delivery_failed:not_connected"),
    );
    montar();
    estado.lote = [evento({ attempt_count: 4 })];
    await processOutboxBatch();
    expect(mensagem()).toMatchObject({ status: "failed", error: AVISOS_DE_ENVIO.desconectado });
    expect(outbox()).toMatchObject({
      status: "DEAD_LETTER",
      last_error: "whatsapp_evolution_delivery_failed:not_connected",
    });
  });
});

// (substitui o texto "does not pre-gate realtime delivery on cached whatsapp_status":
// a regra é do handler do canal whatsapp em channel-handlers.server.ts)
describe("outbox: aviso de agendamento não depende do cache de status", () => {
  it("shops.whatsapp_status desatualizado ('disconnected') não impede o envio", async () => {
    montar();
    estado.sb!.tabelas.shops = [
      {
        id: LOJA,
        name: "Studio X",
        timezone: "America/Sao_Paulo",
        whatsapp_status: "disconnected",
      },
    ];
    // a ficha guarda a forma nacional (F23, 20261124002390); o envio põe o 55
    estado.sb!.tabelas.clients = [{ id: "cliente-1", shop_id: LOJA, phone: "11988887777" }];
    estado.lote = [
      evento({
        event_type: "APPOINTMENT_CANCELLED",
        aggregate_id: "agendamento-1",
        payload: {
          shop_id: LOJA,
          client_id: "cliente-1",
          appointment_id: "agendamento-1",
          starts_at: "2026-12-10T12:00:00Z",
        },
      }),
    ];
    await processOutboxBatch();
    expect(estado.sendText).toHaveBeenCalledWith(
      expect.objectContaining({ to: "5511988887777", shopId: LOJA, deliveryRetries: 0 }),
    );
  });

  it("ficha estrangeira ('+7 …'): o aviso é pulado, nunca vai com um 55 inventado", async () => {
    montar();
    estado.sb!.tabelas.clients = [{ id: "cliente-1", shop_id: LOJA, phone: "+7 999 123 4567" }];
    estado.lote = [
      evento({
        event_type: "APPOINTMENT_CANCELLED",
        aggregate_id: "agendamento-1",
        payload: {
          shop_id: LOJA,
          client_id: "cliente-1",
          appointment_id: "agendamento-1",
          starts_at: "2026-12-10T12:00:00Z",
        },
      }),
    ];
    await processOutboxBatch();
    expect(estado.sendText).not.toHaveBeenCalled();
  });
});

describe("autenticação exigida", () => {
  it("toda server function registra o middleware de sessão (o userId não vem do navegador)", async () => {
    const { requireSupabaseAuth } = await import("@/integrations/supabase/auth-middleware");
    for (const [nome, fn] of Object.entries({ sendWhatsAppReply })) {
      expect((fn as unknown as { middlewares: unknown[] }).middlewares, nome).toContain(
        requireSupabaseAuth,
      );
    }
  });
});
