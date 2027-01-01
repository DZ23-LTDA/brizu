// Entrada do WhatsApp sem a loja resolvida: o telefone de destino escolhe a loja. Nunca pode entregar a mensagem
// a uma loja que não é a dona do número, nem confundir banco fora do ar com loja inexistente.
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
vi.mock("@/lib/sofia/sofia-trace.server", () => ({
  createSofiaTracer: () => ({ emit: vi.fn() }),
}));
vi.mock("@/lib/atendimento/ficha-pelo-whatsapp.server", () => ({
  fichaPeloWhatsApp: async () => ({ ficha: null, nacional: null, podeCriar: false, erro: null }),
}));
vi.mock("@/lib/atendimento/ficha-a-conferir.server", () => ({
  fichaAConferirDesde: async () => null,
}));

import { processWhatsAppInbound } from "@/lib/atendimento/whatsapp-inbound.server";

type Loja = { id: string; phone: string | null };
function montar(lojas: Loja[], erros?: Record<string, { message: string }>) {
  estado.sb = makeSupabaseMock(
    {
      shops: lojas.map((l) => ({ ...l, whatsapp_status: "connected" })),
      whatsapp_conversations: [],
      whatsapp_messages: [],
    },
    {
      gravar: true,
      erros,
      padroes: { whatsapp_conversations: { id: "conversa-1" } },
      rpc: { brizu_resposta_automatica: () => false },
    },
  );
}
const conversas = () => estado.sb!.tabelas.whatsapp_conversations as Array<{ shop_id: string }>;
const receber = (to: string) =>
  processWhatsAppInbound({ from: "5511988887777", to, external_id: "msg-1", body: "oi" });

const SP = { id: "loja-sp", phone: "(11) 98765-4321" };
const RIO = { id: "loja-rio", phone: "+55 21 98765-4321" };

describe("entrada do WhatsApp: a loja pelo telefone de destino", () => {
  beforeEach(() => montar([SP, RIO]));

  it.each([
    ["5511987654321", "loja-sp"],
    ["5521987654321", "loja-rio"],
    // celular antigo, sem o nono dígito, como o WhatsApp ainda manda
    ["552187654321", "loja-rio"],
  ])("%s vai para %s, mesmo com o final igual em outro DDD", async (to, loja) => {
    expect(await receber(to)).toEqual({ ok: true });
    expect(conversas().map((c) => c.shop_id)).toEqual([loja]);
  });

  it("só existe a loja de outro DDD: não entrega a ela", async () => {
    montar([SP]);
    expect(await receber("5521987654321")).toMatchObject({ ok: false, error: "shop_not_found" });
    expect(conversas()).toHaveLength(0);
  });

  it.each(["--------", "+7 999 123 4567", "87654321"])(
    "destino que não é número do Brasil (%s): não cai na primeira loja",
    async (to) => {
      expect(await receber(to)).toMatchObject({ ok: false, error: "shop_not_found" });
      expect(conversas()).toHaveLength(0);
    },
  );

  it("duas lojas com o mesmo número: não escolhe uma por sorte", async () => {
    montar([SP, { id: "loja-dupla", phone: "11987654321" }]);
    expect(await receber("5511987654321")).toMatchObject({ ok: false, error: "shop_not_found" });
    expect(conversas()).toHaveLength(0);
  });

  it("a loja que passa da primeira página de 1000 também recebe", async () => {
    const outras = Array.from({ length: 1001 }, (_, i) => ({
      id: `loja-${String(i).padStart(4, "0")}`,
      phone: `1132${String(i).padStart(6, "0")}`,
    }));
    montar([...outras, { id: "loja-ultima", phone: "11987654321" }]);
    expect(await receber("5511987654321")).toEqual({ ok: true });
    expect(conversas().map((c) => c.shop_id)).toEqual(["loja-ultima"]);
  });

  it("banco fora do ar: não é 'loja não encontrada', para quem enviou tentar de novo", async () => {
    montar([SP], { "shops.select": { message: "fora do ar" } });
    expect(await receber("5511987654321")).toEqual({ ok: false, error: "shop_lookup_failed" });
  });
});
