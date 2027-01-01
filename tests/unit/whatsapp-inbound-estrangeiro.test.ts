// Entrada do WhatsApp (F23, migração 20261124002390): o remetente é gravado
// como veio, com o DDI; nunca ganha um 55 posto por tamanho (achado ALTO do
// Codex, rodada 2). A ficha vem da regra única do banco (fichaPeloWhatsApp ->
// public.brizu_ficha_pelo_whatsapp), que recebe o número como veio.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { makeSupabaseMock } from "../setup/supabase-mock";

const estado = vi.hoisted(() => ({
  sb: null as null | ReturnType<typeof import("../setup/supabase-mock").makeSupabaseMock>,
  ficha: vi.fn(),
  aConferir: vi.fn(async (_id: string | null): Promise<string | null> => null),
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
  fichaPeloWhatsApp: estado.ficha,
}));

vi.mock("@/lib/atendimento/ficha-a-conferir.server", () => ({
  fichaAConferirDesde: estado.aConferir,
}));

import { processWhatsAppInbound } from "@/lib/atendimento/whatsapp-inbound.server";

const LOJA = "loja-1";

function montar() {
  estado.sb = makeSupabaseMock(
    {
      shops: [{ id: LOJA, phone: "5511900000000", whatsapp_status: "connected" }],
      whatsapp_conversations: [],
      whatsapp_messages: [],
    },
    {
      gravar: true,
      padroes: { whatsapp_conversations: { id: "conversa-1" } },
      rpc: { brizu_resposta_automatica: () => false },
    },
  );
  estado.ficha.mockReset();
}

function conversas() {
  return estado.sb!.tabelas.whatsapp_conversations as Array<Record<string, unknown>>;
}

describe("entrada do WhatsApp: remetente com o DDI", () => {
  beforeEach(montar);

  it("estrangeiro de 11 dígitos: conversa sem 55 inventado e sem ficha", async () => {
    estado.ficha.mockResolvedValue({ ficha: null, nacional: null, podeCriar: false, erro: null });
    const r = await processWhatsAppInbound({
      from: "79991234567",
      to: "5511900000000",
      external_id: "msg-estrangeiro",
      body: "oi",
    });
    expect(r).toEqual({ ok: true });
    // a regra recebe o número como veio, sem 55 na frente
    expect(estado.ficha).toHaveBeenCalledWith(LOJA, "79991234567");
    expect(conversas()).toHaveLength(1);
    expect(conversas()[0]).toMatchObject({ phone: "79991234567", client_id: null });
  });

  it("brasileiro com 55: conversa com o número como veio e ligada à ficha da regra", async () => {
    estado.ficha.mockResolvedValue({
      ficha: { id: "ficha-br-79", name: "Cliente de Aracaju" },
      nacional: "79991234567",
      podeCriar: false,
      erro: null,
    });
    const r = await processWhatsAppInbound({
      from: "+55 79 99123-4567",
      to: "5511900000000",
      external_id: "msg-brasileiro",
      body: "oi",
    });
    expect(r).toEqual({ ok: true });
    expect(estado.ficha).toHaveBeenCalledWith(LOJA, "5579991234567");
    expect(conversas()[0]).toMatchObject({ phone: "5579991234567", client_id: "ficha-br-79" });
  });
});

describe("entrada do WhatsApp: número parado (3279)", () => {
  beforeEach(montar);
  const achada = {
    ficha: { id: "ficha-br-79", name: "Cliente de Aracaju" },
    nacional: "79991234567",
    podeCriar: false,
    erro: null,
  };
  const entrar = () =>
    processWhatsAppInbound({
      from: "5579991234567",
      to: "5511900000000",
      external_id: "msg-parado",
      body: "oi",
    });

  it("ficha liberada: sem nome do WhatsApp, a conversa leva o da ficha", async () => {
    estado.ficha.mockResolvedValue(achada);
    await entrar();
    expect(conversas()[0]).toMatchObject({ contact_name: "Cliente de Aracaju" });
  });

  it("ficha a conferir: o nome de quem usava o número não vira o da conversa", async () => {
    estado.ficha.mockResolvedValue(achada);
    estado.aConferir.mockResolvedValueOnce("2026-12-01T00:00:00Z");
    await entrar();
    expect(conversas()[0]).toMatchObject({ contact_name: "5579991234567" });
  });
});

describe("entrada do WhatsApp: loja resolvida por quem autenticou", () => {
  beforeEach(montar);

  it("com shop_id (webhook da Meta), a loja é ESSA: o telefone de destino não decide", async () => {
    estado.ficha.mockResolvedValue({ ficha: null, nacional: null, podeCriar: false, erro: null });
    const r = await processWhatsAppInbound({
      shop_id: "loja-do-phone-number-id",
      from: "5511988887777",
      // o número da loja-1: procurar pelo telefone levaria a mensagem para ela
      to: "5511900000000",
      external_id: "msg-com-loja",
      body: "oi",
    });
    expect(r).toEqual({ ok: true });
    expect(estado.ficha).toHaveBeenCalledWith("loja-do-phone-number-id", "5511988887777");
    expect(conversas()[0]).toMatchObject({ shop_id: "loja-do-phone-number-id" });
  });

  it("shop_id informado e vazio: erro, sem cair na busca pelo telefone", async () => {
    const r = await processWhatsAppInbound({
      shop_id: "  ",
      from: "5511988887777",
      to: "5511900000000",
      external_id: "msg-loja-vazia",
      body: "oi",
    });
    expect(r).toMatchObject({ ok: false, error: "shop_not_found" });
    expect(conversas()).toHaveLength(0);
  });
});
