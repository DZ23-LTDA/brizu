/**
 * O áudio recebido volta para a tela só para a equipe do estabelecimento da conversa, só da
 * mensagem dela, e sem chamar IA. O provedor é o fetch falso; o resto é o código de verdade.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { makeSupabaseMock } from "../setup/supabase-mock";

const LOJA = "11111111-1111-4111-8111-111111111111";
const OUTRA = "22222222-2222-4222-8222-222222222222";
const CONV = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const CONV_DA_OUTRA = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const AUDIO = "00000000-0000-4000-8000-000000000001";
const ENVIADO = "00000000-0000-4000-8000-000000000002";
const FOTO = "00000000-0000-4000-8000-000000000003";
const AUDIO_DA_OUTRA = "00000000-0000-4000-8000-000000000004";

const estado = vi.hoisted(() => ({
  // o que o servidor lê e o que o banco deixa a pessoa ler (RLS)
  sb: null as null | ReturnType<typeof import("../setup/supabase-mock").makeSupabaseMock>,
  sessao: null as null | ReturnType<typeof import("../setup/supabase-mock").makeSupabaseMock>,
  equipe: true,
  cabe: true,
  provedor: vi.fn(),
}));
vi.mock("@tanstack/react-start", () => ({
  createServerFn: () => {
    let validar: (d: unknown) => unknown = (d) => d;
    const b = {
      middleware: () => b,
      validator: (v: (d: unknown) => unknown) => ((validar = v), b),
      handler: (h: (a: unknown) => unknown) => async (data: unknown) =>
        h({ data: validar(data), context: { supabase: estado.sessao, userId: "pessoa-1" } }),
    };
    return b;
  },
}));
vi.mock("@/integrations/supabase/auth-middleware", () => ({ requireSupabaseAuth: {} }));
vi.mock("@/integrations/supabase/client.server", () => ({
  get supabaseAdmin() {
    return estado.sb;
  },
}));
vi.mock("@/lib/infra/rate-limit.server", () => ({
  checkRateLimit: async () => ({ allowed: estado.cabe }),
}));
vi.mock("@/lib/infra/logger", () => ({ logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn() } }));

import {
  AUDIO_NAO_ENTREGUE,
  AUDIO_INDISPONIVEL,
  buscarAudioRecebido,
} from "@/lib/atendimento/audio-recebido.functions";
import { instanceNameForShop } from "@/lib/atendimento/instancia-da-loja.server";
import { RECUSA_OUTRA_LOJA, RECUSA_SEM_EQUIPE } from "@/lib/atendimento/whatsapp-conversa-da-loja";

const pedir = (muda: Record<string, string> = {}) =>
  (buscarAudioRecebido as unknown as (d: unknown) => Promise<unknown>)({
    conversationId: CONV,
    shopId: LOJA,
    messageId: AUDIO,
    ...muda,
  });
const responde = (corpo: unknown) =>
  estado.provedor.mockImplementation(async () => Response.json(corpo));

beforeEach(() => {
  vi.stubEnv("EVOLUTION_API_KEY", "chave-de-teste");
  vi.stubEnv("EVOLUTION_API_URL", "https://evolution.invalid");
  vi.stubGlobal("fetch", estado.provedor);
  estado.provedor.mockReset();
  responde({ base64: "T2dnUw==", mimetype: "audio/ogg; codecs=opus" });
  estado.equipe = true;
  estado.cabe = true;
  const msg = (id: string, conv: string, loja: string, direction: string, media_type: string) => ({
    id,
    conversation_id: conv,
    shop_id: loja,
    direction,
    media_type,
    external_id: `wa-${id.at(-1)}`,
  });
  const tabelas = {
    whatsapp_conversations: [
      { id: CONV, shop_id: LOJA, phone: "5511900000001" },
      { id: CONV_DA_OUTRA, shop_id: OUTRA, phone: "5511900000002" },
    ],
    whatsapp_messages: [
      msg(AUDIO, CONV, LOJA, "inbound", "audio"),
      msg(ENVIADO, CONV, LOJA, "outbound", "audio"),
      msg(FOTO, CONV, LOJA, "inbound", "image"),
      msg(AUDIO_DA_OUTRA, CONV_DA_OUTRA, OUTRA, "inbound", "audio"),
    ],
    shops: [
      { id: LOJA, whatsapp_instance_name: instanceNameForShop(LOJA) },
      { id: OUTRA, whatsapp_instance_name: instanceNameForShop(OUTRA) },
    ],
  };
  const rpc = { is_shop_staff: () => estado.equipe };
  estado.sb = makeSupabaseMock(tabelas, { rpc });
  // a coluna da conexão é fechada à sessão
  estado.sessao = makeSupabaseMock({ ...tabelas, shops: [] }, { rpc });
});

describe("ouvir o áudio recebido", () => {
  it("a equipe ouve: uma ida ao provedor, com a chave do banco, e nenhuma à IA", async () => {
    await expect(pedir()).resolves.toEqual({
      base64: "T2dnUw==",
      mimeType: "audio/ogg; codecs=opus",
    });
    expect(estado.provedor).toHaveBeenCalledTimes(1);
    const [url, init] = estado.provedor.mock.calls[0]!;
    expect(url).toBe(
      `https://evolution.invalid/chat/getBase64FromMediaMessage/${instanceNameForShop(LOJA)}`,
    );
    expect(JSON.parse(init.body).message.key).toEqual({
      id: "wa-1",
      remoteJid: "5511900000001@s.whatsapp.net",
      fromMe: false,
    });
  });

  it("com o nome da conexão de outro estabelecimento gravado no seu, não ouve", async () => {
    estado.sb!.tabelas.shops![0]!.whatsapp_instance_name = instanceNameForShop(OUTRA);
    await expect(pedir()).rejects.toThrow(AUDIO_INDISPONIVEL);
    expect(estado.provedor).not.toHaveBeenCalled();
  });

  it("de mensagem apagada para todos não se busca o áudio no provedor", async () => {
    for (const banco of [estado.sb!, estado.sessao!])
      banco.tabelas.whatsapp_messages![0]!.apagada_em = "2031-01-01T00:00:00Z";
    await expect(pedir()).rejects.toThrow(AUDIO_INDISPONIVEL);
    expect(estado.provedor).not.toHaveBeenCalled();
  });

  it("quem não é da equipe não ouve", async () => {
    estado.equipe = false;
    await expect(pedir()).rejects.toThrow(RECUSA_SEM_EQUIPE);
    expect(estado.provedor).not.toHaveBeenCalled();
  });

  it.each(["whatsapp_conversations", "whatsapp_messages"])(
    "quem o banco não deixa ler %s não ouve, mesmo sendo da equipe",
    async (fechada) => {
      const { whatsapp_conversations, whatsapp_messages } = estado.sb!.tabelas;
      estado.sessao = makeSupabaseMock(
        { whatsapp_conversations, whatsapp_messages, [fechada]: [] } as never,
        { rpc: { is_shop_staff: () => true } },
      );
      await expect(pedir()).rejects.toThrow();
      expect(estado.provedor).not.toHaveBeenCalled();
    },
  );

  it("a conversa de outro estabelecimento não é encontrada", async () => {
    await expect(pedir({ conversationId: CONV_DA_OUTRA })).rejects.toThrow(RECUSA_OUTRA_LOJA);
    expect(estado.provedor).not.toHaveBeenCalled();
  });

  it.each([
    ["mensagem de outra conversa", AUDIO_DA_OUTRA],
    ["áudio que o estabelecimento mandou", ENVIADO],
    ["mensagem que não é áudio", FOTO],
  ])("%s: nada é buscado", async (_caso, messageId) => {
    await expect(pedir({ messageId })).rejects.toThrow(AUDIO_INDISPONIVEL);
    expect(estado.provedor).not.toHaveBeenCalled();
  });

  it("sem lugar no limite por pessoa, nada é buscado", async () => {
    estado.cabe = false;
    await expect(pedir()).rejects.toThrow("Aguarde um instante");
    expect(estado.provedor).not.toHaveBeenCalled();
  });

  it.each([["página no lugar do áudio", { base64: "PGh0bWw+", mimetype: "text/html" }]])(
    "%s: recusado",
    async (_caso, corpo) => {
      responde(corpo);
      await expect(pedir()).rejects.toThrow(AUDIO_INDISPONIVEL);
    },
  );

  it.each([
    ["o provedor recusa", 400, {}, AUDIO_NAO_ENTREGUE],
    ["o provedor responde sem o arquivo", 200, {}, AUDIO_NAO_ENTREGUE],
    ["o provedor está fora do ar", 503, {}, AUDIO_INDISPONIVEL],
  ])("%s: a tela diz o que houve", async (_caso, status, corpo, mensagem) => {
    estado.provedor.mockImplementation(async () => Response.json(corpo, { status }));
    await expect(pedir()).rejects.toThrow(mensagem);
  });

  it("arquivo grande demais: a leitura para no teto, com prazo para o provedor", async () => {
    let lidos = 0;
    estado.provedor.mockImplementation(
      async () =>
        new Response(
          new ReadableStream({
            pull(c) {
              lidos += 1024 * 1024;
              c.enqueue(new Uint8Array(1024 * 1024));
            },
          }),
        ),
    );
    await expect(pedir()).rejects.toThrow(AUDIO_INDISPONIVEL);
    expect(lidos).toBeLessThan(13 * 1024 * 1024);
    expect(estado.provedor.mock.calls[0]![1].signal).toBeInstanceOf(AbortSignal);
  });
});
