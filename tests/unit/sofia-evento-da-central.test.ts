import { beforeEach, describe, expect, it, vi } from "vitest";

const { linhas, filtros, bloqueio } = vi.hoisted(() => ({
  linhas: {} as Record<string, { data: unknown; error: unknown }>,
  filtros: [] as string[],
  bloqueio: { data: false as unknown, error: null as unknown },
}));

vi.mock("@/integrations/supabase/client.server", () => ({
  supabaseAdmin: {
    rpc: async (nome: string) => (nome === "brizu_numero_bloqueado" ? bloqueio : {}),
    from: (tabela: string) => {
      const q = {
        select: () => q,
        eq: (coluna: string, valor: string) => {
          filtros.push(`${tabela}.${coluna}=${valor}`);
          return q;
        },
        maybeSingle: async () => linhas[tabela],
      };
      return q;
    },
  },
}));

import { eventoDaCentral } from "@/lib/sofia/sofia-evento-da-central.server";

const item = { shop_id: "loja-a", conversation_id: "conversa-a", message_id: "mensagem-a" };
const guardado = { event: "messages.upsert", instance: "inst-a", data: { key: { id: "ext-a" } } };

describe("evento remontado para a central da Sofia", () => {
  beforeEach(() => {
    filtros.length = 0;
    Object.assign(bloqueio, { data: false, error: null });
    linhas.whatsapp_messages = { data: { body: "oi", external_id: "ext-a" }, error: null };
    linhas.whatsapp_conversations = {
      data: { phone: "5511999999999", contact_name: "Ana" },
      error: null,
    };
  });

  it("número bloqueado não vai à central; sem saber, a fila tenta de novo", async () => {
    bloqueio.data = true;
    await expect(eventoDaCentral(item, guardado)).resolves.toBe("numero_bloqueado");
    Object.assign(bloqueio, { data: null, error: { message: "fora do ar" } });
    await expect(eventoDaCentral(item, guardado)).resolves.toBeNull();
  });

  it("remonta o evento com o texto do banco, sempre filtrando pela loja", async () => {
    await expect(eventoDaCentral(item, guardado)).resolves.toEqual({
      event: "messages.upsert",
      instance: "inst-a",
      data: {
        key: { id: "ext-a", remoteJid: "5511999999999@s.whatsapp.net", fromMe: false },
        pushName: "Ana",
        message: { conversation: "oi" },
      },
    });
    expect(filtros).toContain("whatsapp_messages.shop_id=loja-a");
    expect(filtros).toContain("whatsapp_conversations.shop_id=loja-a");
    // os ids citados que a fila guarda (3350) são só do banco: não vão para a central
    const comCitadas = { ...guardado, citadas: [{ stanzaId: "ext-z" }] };
    // uma chamada por vez: duas ao mesmo tempo fariam o vitest entregar o módulo de verdade no lugar do simulado
    const semCitadas = await eventoDaCentral(item, guardado);
    expect(await eventoDaCentral(item, comCitadas)).toEqual(semCitadas);
    // a mensagem tem de ser recebida e da mesma conversa do item: nunca o texto de um com o telefone de outro
    expect(filtros).toContain("whatsapp_messages.conversation_id=conversa-a");
    expect(filtros).toContain("whatsapp_messages.direction=inbound");
  });

  it.each([
    ["whatsapp_messages", { body: "oi", external_id: null }],
    ["whatsapp_conversations", { phone: "", contact_name: "Ana" }],
  ])("sem id do provedor ou telefone (%s) não há evento", async (tabela, data) => {
    linhas[tabela] = { data, error: null };
    await expect(eventoDaCentral(item, guardado)).resolves.toBeNull();
  });

  it.each(["whatsapp_messages", "whatsapp_conversations"])(
    "sem a linha de %s não há evento",
    async (tabela) => {
      linhas[tabela] = { data: null, error: null };
      await expect(eventoDaCentral(item, guardado)).resolves.toBeNull();
    },
  );
});
