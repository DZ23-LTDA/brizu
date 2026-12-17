// "SAIR" no WhatsApp (F27-9): quais mensagens são o pedido, e o que a entrada
// pela API oficial (meta-webhook) faz com ele.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { makeSupabaseMock } from "../setup/supabase-mock";

const estado = vi.hoisted(() => ({
  sb: null as null | ReturnType<typeof import("../setup/supabase-mock").makeSupabaseMock>,
  registrar: vi.fn(),
  responder: vi.fn(),
}));

vi.mock("@/integrations/supabase/client.server", () => ({
  get supabaseAdmin() {
    return estado.sb;
  },
}));
vi.mock("@/lib/sofia/sofia-trace.server", () => ({
  createSofiaTracer: () => ({ emit: vi.fn() }),
}));
vi.mock("@/lib/atendimento/ficha-pelo-whatsapp.server", () => ({
  fichaPeloWhatsApp: async () => ({ ficha: null }),
}));
vi.mock("@/lib/atendimento/sair-das-ofertas.server", () => ({
  registrarSaida: estado.registrar,
  responderSaida: estado.responder,
}));

import { ehPedidoDeSair, textoDaSaida } from "@/lib/atendimento/pedido-de-sair";
import { processWhatsAppInbound } from "@/lib/atendimento/whatsapp-inbound.server";

const receber = (body: string, extra: { media_type?: string } = {}) =>
  processWhatsAppInbound({
    from: "5561999990000",
    to: "5511900000000",
    external_id: "wamid-1",
    body,
    ...extra,
  });

describe("o que é pedido de saída", () => {
  it.each([
    "sair",
    "Sair!",
    "PARAR.",
    "  pare  ",
    "Stop",
    "descadastrar",
    "Cancelar mensagens",
    "parar   de receber",
    "Não quero receber",
    "nao quero receber mensagens",
    "sair 👍",
  ])("%j é", (texto) => expect(ehPedidoDeSair(texto)).toBe(true));

  it.each([
    "não quero",
    "cancelar",
    "quero sair mais cedo",
    "vou sair agora, chego 15h",
    "parar onde?",
    "",
    null,
  ])("%j não é", (texto) => expect(ehPedidoDeSair(texto)).toBe(false));

  it("o texto começa como o banco reconhece para não engolir o '1' do lembrete", () => {
    expect(textoDaSaida("Loja X")).toMatch(/^Pronto\. Loja X não vai mais te mandar ofertas\./);
  });
});

describe("SAIR pela API oficial", () => {
  beforeEach(() => {
    estado.sb = makeSupabaseMock(
      {
        shops: [{ id: "loja-1", phone: "5511900000000", whatsapp_status: "connected" }],
        whatsapp_conversations: [],
        whatsapp_messages: [],
      },
      { gravar: true, padroes: { whatsapp_conversations: { id: "conversa-1" } } },
    );
    estado.registrar.mockReset().mockResolvedValue({ resultado: "registrado", loja: "Loja" });
    estado.responder.mockReset().mockResolvedValue(undefined);
  });

  it("registra na loja que recebeu e responde pela mesma mensagem", async () => {
    await receber("Sair");
    expect(estado.registrar).toHaveBeenCalledWith("loja-1", "5561999990000");
    expect(estado.responder).toHaveBeenCalledWith(
      expect.objectContaining({
        shopId: "loja-1",
        conversationId: "conversa-1",
        mensagemId: "wamid-1",
      }),
    );
  });

  it("conversa comum e áudio não registram", async () => {
    await receber("oi, quero sair mais cedo");
    await receber("sair", { media_type: "audio" });
    expect(estado.registrar).not.toHaveBeenCalled();
  });

  it("falha ao gravar sobe o erro (a Meta reentrega) e não responde", async () => {
    estado.registrar.mockRejectedValue(new Error("fora do ar"));
    await expect(receber("sair")).rejects.toThrow("fora do ar");
    expect(estado.responder).not.toHaveBeenCalled();
  });
});
