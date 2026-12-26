/**
 * Fila de saída atômica da MÍDIA do atendimento (migração 20261124002410), do
 * lado do worker: o consumidor do outbox entrega pelo handler do canal com o
 * evento WHATSAPP_REPLY_REQUESTED de kind 'media'. A URL do arquivo é assinada
 * só na hora do envio (nunca está no evento), o envio vai pelo hub com a trava
 * durável (externalId = event_id), a mensagem só vira 'sent' com o recibo, o
 * que já saiu não sai de novo, e desfecho incerto não reenvia sozinho.
 * Consumidor e handlers REAIS, banco simulado (mock único).
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { makeSupabaseMock } from "../setup/supabase-mock";

const estado = vi.hoisted(() => ({
  sb: null as null | ReturnType<typeof import("../setup/supabase-mock").makeSupabaseMock>,
  sendMedia: vi.fn(),
  sendText: vi.fn(),
  assinar: vi.fn(),
  lote: [] as Array<Record<string, unknown>>,
}));

vi.mock("@/integrations/supabase/client.server", () => ({
  get supabaseAdmin() {
    return estado.sb;
  },
}));
vi.mock("@/lib/atendimento/whatsapp-hub.server", () => ({
  sendMedia: (...a: unknown[]) => estado.sendMedia(...a),
  sendText: (...a: unknown[]) => estado.sendText(...a),
}));
vi.mock("@/lib/atendimento/whatsapp-media-reference", async (original) => ({
  ...(await original<typeof import("@/lib/atendimento/whatsapp-media-reference")>()),
  createProviderHandoffUrl: (...a: unknown[]) => estado.assinar(...a),
}));
vi.mock("@/lib/realtime/observability.server", () => ({
  logEvent: vi.fn(),
  logError: vi.fn(),
  metricCounter: vi.fn(),
  METRICS: new Proxy({}, { get: (_t, k) => String(k) }),
}));

import { processOutboxBatch } from "@/lib/realtime/outbox-consumer.server";
import { AVISO_DE_ENVIO_PERMANENTE } from "@/lib/realtime/erro-permanente";
import { OutboxDeliveryUncertainError } from "@/lib/realtime/delivery-uncertain.server";
import "@/lib/realtime/channel-handlers.server";
import { parseWhatsAppMediaReference } from "@/lib/atendimento/whatsapp-media-reference";

const LOJA = "3a674076-695b-4c1c-8350-96920ad25824";
const OUTRA_LOJA = "5e922af7-e7c2-4ec3-a2e9-8a6a881e79cb";
const CONVERSA = "16b8b789-17de-461b-b6a2-b6e4e5b5e52b";
const MENSAGEM = "0b8a6f7e-1c2d-4e5f-8a9b-0c1d2e3f4a5b";
const REFERENCIA = "dz23-media:v1:referencia-opaca";

function payloadDeMidia(parcial: Record<string, unknown> = {}) {
  return {
    shop_id: LOJA,
    conversation_id: CONVERSA,
    message_id: MENSAGEM,
    to: "+5511999999999",
    kind: "media",
    media_type: "document",
    mime_type: "application/pdf",
    file_name: "contrato.pdf",
    caption: "segue o contrato",
    ...parcial,
  };
}

function montar(opcoes: { status?: string; payload?: Record<string, unknown> } = {}) {
  estado.lote = [
    {
      id: "outbox-1",
      tenant_id: LOJA,
      event_id: "evento-1",
      event_type: "WHATSAPP_REPLY_REQUESTED",
      aggregate_id: MENSAGEM,
      channel: "whatsapp",
      payload: opcoes.payload ?? payloadDeMidia(),
      attempt_count: 0,
      max_attempts: 5,
      claim_token: "vez-1",
    },
  ];
  estado.sb = makeSupabaseMock(
    {
      whatsapp_messages: [
        {
          id: MENSAGEM,
          conversation_id: CONVERSA,
          shop_id: LOJA,
          direction: "outbound",
          status: opcoes.status ?? "queued",
          media_type: "document",
          media_url: REFERENCIA,
          body: "segue o contrato",
          external_id: null,
          error: null,
        },
      ],
      whatsapp_media_pedidos: [
        {
          id: MENSAGEM,
          conversation_id: CONVERSA,
          shop_id: LOJA,
          file_name: "contrato.pdf",
          mime_type: "application/pdf",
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
  estado.sendMedia.mockReset().mockResolvedValue({ status: "sent", id: "wamid-midia-1" });
  estado.sendText.mockReset();
  estado.assinar.mockReset().mockResolvedValue("https://storage.invalid/assinada?token=curto");
});

describe("worker da mídia: recibo, URL assinada na hora e trava", () => {
  it("destino trocado no evento: o arquivo vai para o telefone da conversa", async () => {
    montar({ payload: payloadDeMidia({ to: "+5511888888888" }) });
    await expect(processOutboxBatch()).resolves.toBe(1);
    expect(estado.sendMedia).toHaveBeenCalledTimes(1);
    expect(estado.sendMedia).toHaveBeenCalledWith(
      expect.objectContaining({ to: "+5511999999999" }),
    );
  });

  it("legenda trocada no evento: não envia nem tenta de novo, e a mensagem aparece como falha", async () => {
    montar({ payload: payloadDeMidia({ caption: "golpe" }) });
    await processOutboxBatch();
    expect(estado.sendMedia).not.toHaveBeenCalled();
    const motivo = expect.stringContaining("whatsapp_media_caption_mismatch");
    expect(outbox()).toMatchObject({ status: "DEAD_LETTER", last_error: motivo });
    expect(mensagem()).toMatchObject({ status: "failed", error: AVISO_DE_ENVIO_PERMANENTE });
  });

  it.each([
    ["nome", { file_name: "boleto-urgente.pdf" }],
    ["tipo", { mime_type: "application/x-msdownload" }],
  ])("%s do arquivo trocado no evento: não envia nem tenta de novo", async (_o, troca) => {
    montar({ payload: payloadDeMidia(troca) });
    await processOutboxBatch();
    expect(estado.sendMedia).not.toHaveBeenCalled();
    const motivo = expect.stringContaining("whatsapp_media_file_mismatch");
    expect(outbox()).toMatchObject({ status: "DEAD_LETTER", last_error: motivo });
    expect(mensagem()).toMatchObject({ status: "failed", error: AVISO_DE_ENVIO_PERMANENTE });
  });

  it.each([
    ["image", "foto.jpg", "image/jpeg"],
    ["video", "corte.mp4", "video/mp4"],
    ["document", "tabela.pdf", "application/pdf"],
    ["audio", "recado.ogg", "audio/ogg"],
  ])("%s igual ao pedido gravado sai na primeira tentativa", async (tipo, nome, mime) => {
    montar({ payload: payloadDeMidia({ media_type: tipo, file_name: nome, mime_type: mime }) });
    mensagem().media_type = tipo;
    Object.assign(estado.sb!.tabelas.whatsapp_media_pedidos![0]!, {
      file_name: nome,
      mime_type: mime,
    });
    await expect(processOutboxBatch()).resolves.toBe(1);
    expect(estado.sendMedia).toHaveBeenCalledTimes(1);
    expect(estado.sendMedia).toHaveBeenCalledWith(
      expect.objectContaining({
        midia:
          tipo === "audio"
            ? { kind: "audio" }
            : expect.objectContaining({ kind: tipo, fileName: nome, mimetype: mime }),
      }),
    );
    expect(mensagem()).toMatchObject({ status: "sent" });
  });

  it("legenda com link do horário: o cliente recebe o link inteiro", async () => {
    const legenda = "https://brizu.test/horario#t=Abc_1-9";
    montar({ payload: payloadDeMidia({ caption: legenda }) });
    mensagem().body = "https://brizu.test/horario#t=…";
    await expect(processOutboxBatch()).resolves.toBe(1);
    expect(estado.sendMedia).toHaveBeenCalledWith(
      expect.objectContaining({ midia: expect.objectContaining({ caption: legenda }) }),
    );
  });

  it("assina o arquivo da MENSAGEM na hora e envia pelo hub com a trava (event_id)", async () => {
    montar();
    await expect(processOutboxBatch()).resolves.toBe(1);
    // a URL nasce no envio, a partir da referência da mensagem, para a loja do evento
    expect(estado.assinar).toHaveBeenCalledTimes(1);
    expect(estado.assinar.mock.calls[0]![0]).toMatchObject({
      value: REFERENCIA,
      authorizedShopId: LOJA,
    });
    expect(estado.sendMedia).toHaveBeenCalledWith({
      to: "+5511999999999",
      shopId: LOJA,
      externalId: "evento-1",
      url: "https://storage.invalid/assinada?token=curto",
      finalidade: { tipo: "operacional" },
      midia: {
        kind: "document",
        fileName: "contrato.pdf",
        mimetype: "application/pdf",
        caption: "segue o contrato",
      },
    });
    expect(estado.sendText).not.toHaveBeenCalled();
    expect(mensagem()).toMatchObject({ status: "sent", external_id: "wamid-midia-1", error: null });
    expect(outbox()).toMatchObject({ status: "DELIVERED" });
    // nenhuma URL fica gravada: nem na mensagem, nem no log
    expect(JSON.stringify(estado.sb!.tabelas)).not.toContain("token=curto");
  });

  it("áudio vai sem nome nem legenda", async () => {
    montar({ payload: payloadDeMidia({ media_type: "audio", mime_type: "audio/ogg" }) });
    mensagem().media_type = "audio";
    await expect(processOutboxBatch()).resolves.toBe(1);
    expect(estado.sendMedia.mock.calls[0]![0]).toMatchObject({ midia: { kind: "audio" } });
  });

  it.each(["sent", "delivered", "read"])(
    "já saiu (%s): pula, sem assinar, enviar de novo nem regredir o status",
    async (status) => {
      montar({ status });
      await expect(processOutboxBatch()).resolves.toBe(1);
      expect(estado.assinar).not.toHaveBeenCalled();
      expect(estado.sendMedia).not.toHaveBeenCalled();
      expect(mensagem()).toMatchObject({ status });
      expect(outbox()).toMatchObject({ status: "DELIVERED" });
    },
  );

  it("desfecho incerto: não reenvia; a mensagem fica 'confirmação pendente'", async () => {
    estado.sendMedia.mockRejectedValue(
      new OutboxDeliveryUncertainError("whatsapp_media_delivery_uncertain"),
    );
    montar();
    await expect(processOutboxBatch()).rejects.toThrow("outbox_batch_persistence_failed");
    expect(estado.sendMedia).toHaveBeenCalledTimes(1);
    expect(outbox()).toMatchObject({ status: "PROCESSING" });
    expect(mensagem()).toMatchObject({
      status: "queued",
      error: "delivery_confirmation_pending:whatsapp_media_delivery_uncertain",
    });
  });

  it("evento de outra loja que a da mensagem: recusa, nada assinado nem enviado", async () => {
    montar({ payload: payloadDeMidia({ shop_id: OUTRA_LOJA }) });
    await processOutboxBatch().catch(() => undefined);
    expect(estado.assinar).not.toHaveBeenCalled();
    expect(estado.sendMedia).not.toHaveBeenCalled();
    expect(mensagem()).toMatchObject({ status: expect.not.stringMatching(/^sent$/) });
  });

  it("tipo do evento diferente do da mensagem: recusa, nada enviado", async () => {
    montar({ payload: payloadDeMidia({ media_type: "image" }) });
    await processOutboxBatch().catch(() => undefined);
    expect(estado.sendMedia).not.toHaveBeenCalled();
  });

  it("texto continua pelo caminho do texto (kind ausente)", async () => {
    estado.sendText.mockResolvedValue({ status: "sent", id: "wamid-texto" });
    montar({
      payload: {
        shop_id: LOJA,
        conversation_id: CONVERSA,
        message_id: MENSAGEM,
        to: "+5511999999999",
        text: "segue o contrato",
      },
    });
    await expect(processOutboxBatch()).resolves.toBe(1);
    expect(estado.sendText).toHaveBeenCalledTimes(1);
    expect(estado.sendMedia).not.toHaveBeenCalled();
  });
});

describe("a referência gravada pela fila (SQL) é a que o worker sabe ler (TS)", () => {
  // Gerada no banco local pela MESMA expressão de enqueue_whatsapp_media
  // (json_build_object::text + base64url sem "="), com ids fixos. Se a
  // codificação do SQL e a leitura do TS se desencontrarem, este caso cai.
  const DO_BANCO =
    "dz23-media:v1:eyJ2ZXJzaW9uIiA6IDEsICJidWNrZXQiIDogIndoYXRzYXBwLW1lZGlhIiwgInNob3BJZCIgOiAiMTExMTExMTEtMTExMS00MTExLTgxMTEtMTExMTExMTExMTExIiwgInBhdGgiIDogIjExMTExMTExLTExMTEtNDExMS04MTExLTExMTExMTExMTExMS9hYWFhYWFhYS1hYWFhLTRhYWEtOGFhYS1hYWFhYWFhYWFhYWEvZDEwMDAwMDAtMDAwMC00MDAwLTgwMDAtMDAwMDAwMDAwMDAxIn0";

  it("decodifica para o bucket, a loja e o caminho do pedido", () => {
    expect(parseWhatsAppMediaReference(DO_BANCO)).toEqual({
      kind: "storage",
      reference: {
        version: 1,
        bucket: "whatsapp-media",
        shopId: "11111111-1111-4111-8111-111111111111",
        path: "11111111-1111-4111-8111-111111111111/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa/d1000000-0000-4000-8000-000000000001",
      },
    });
  });
});
