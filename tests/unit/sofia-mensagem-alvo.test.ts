/**
 * O item da fila responde UMA mensagem de entrada (sofiaBarberReply com
 * mensagemAlvo): se já chegou outra mais nova, ele termina sem responder nem
 * reservar ("mensagem_superada"); se a última da conversa é de saída, a guarda
 * anterior encerra ("last_not_inbound") — a reserva nunca recebe o id de uma
 * mensagem de saída.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { makeSupabaseMock } from "../setup/supabase-mock";

const estado = vi.hoisted(() => ({
  sb: null as null | ReturnType<typeof import("../setup/supabase-mock").makeSupabaseMock>,
}));

vi.mock("@/integrations/supabase/client.server", () => ({
  get supabaseAdmin() {
    return estado.sb;
  },
}));
vi.mock("@/lib/sofia/ai/ai-router.server", () => ({
  getModelForTask: vi.fn(),
  getProviderChain: vi.fn(() => []),
}));

import { mensagemDaProva } from "@/lib/atendimento/prova-do-numero";
import { sofiaBarberReply } from "@/lib/sofia/sofia-barber.server";

const mensagem = (id: string, direction: string, minuto: number) => ({
  id,
  conversation_id: "conv-1",
  shop_id: "loja-1",
  direction,
  body: `texto ${id}`,
  media_type: null,
  external_id: null,
  created_at: `2026-12-02T10:${String(minuto).padStart(2, "0")}:00.000Z`,
});

function montar(mensagens: ReturnType<typeof mensagem>[]) {
  estado.sb = makeSupabaseMock(
    {
      shops: [{ id: "loja-1", name: "Studio X", ai_auto_reply_enabled: true }],
      shop_secrets: [],
      whatsapp_conversations: [
        {
          id: "conv-1",
          shop_id: "loja-1",
          phone: "5511999990000",
          contact_name: "Cliente",
          ai_paused_until: null,
          status: "open",
          assigned_to: null,
          client_id: null,
          human_requested: false,
        },
      ],
      whatsapp_messages: mensagens,
    },
    {
      rpc: {
        rate_limit_check: () => [{ allowed: true, current_count: 1, retry_after: 0 }],
        brizu_numero_bloqueado: () => ({ data: false, error: null }),
        brizu_recurso_liberado: () => ({ data: true, error: null }),
      },
    },
  );
}

describe("Sofia responde a mensagem do item da fila", () => {
  beforeEach(() => {
    estado.sb = null;
  });

  it("chegou mensagem de entrada mais nova: o item da antiga termina sem responder", async () => {
    montar([mensagem("m-1", "inbound", 1), mensagem("m-2", "inbound", 2)]);
    expect(await sofiaBarberReply("loja-1", "conv-1", "m-1")).toEqual({
      ok: false,
      skipped: "mensagem_superada",
    });
    expect(estado.sb!.chamadasRpc.map((c) => c.nome)).not.toContain("sofia_reservar_por_mensagem");
  });

  it("a última da conversa é de saída: encerra antes, sem tomar a de saída como alvo", async () => {
    montar([mensagem("m-1", "inbound", 1), mensagem("o-1", "outbound", 2)]);
    expect(await sofiaBarberReply("loja-1", "conv-1", "m-1")).toEqual({
      ok: false,
      skipped: "last_not_inbound",
    });
  });

  it("a ordem de gravação decide, não a ordem em que o banco devolve as linhas", async () => {
    // gravadas fora de ordem: a mais nova (por created_at) é m-2
    montar([mensagem("m-2", "inbound", 2), mensagem("m-1", "inbound", 1)]);
    expect((await sofiaBarberReply("loja-1", "conv-1", "m-1")).skipped).toBe("mensagem_superada");
  });

  describe("confirmação do número pedida pela página (3448)", () => {
    const prova = (id: string, minuto: number) => ({
      ...mensagem(id, "inbound", minuto),
      body: mensagemDaProva("Studio X", "BZ-ABCD2345"),
    });
    const perdida = ["mensagem_superada", "no_messages", "last_not_inbound"];

    it("chegou depois da pergunta: a pergunta continua sendo respondida", async () => {
      montar([mensagem("m-1", "inbound", 1), prova("m-2", 2)]);
      expect(perdida).not.toContain((await sofiaBarberReply("loja-1", "conv-1", "m-1")).skipped);
    });

    it("virou mensagem comum (passou do limite por hora): também é respondida", async () => {
      montar([mensagem("m-1", "inbound", 1), prova("m-2", 2)]);
      expect(perdida).not.toContain((await sofiaBarberReply("loja-1", "conv-1", "m-2")).skipped);
    });
  });
});
