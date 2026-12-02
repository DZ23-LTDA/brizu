/**
 * Server functions do WhatsApp conferem a LOJA (correção 11): a conversa tem
 * de ser da loja que a tela opera e quem chama tem de ser da equipe dela.
 * Antes só o RLS protegia: quem é da equipe de duas lojas operava a conversa
 * de uma pela tela da outra (enviar, mídia via Storage com a chave de serviço,
 * assumir/devolver, marcar lida, sugerir resposta). Por comportamento, com o
 * mock único: recusa sem efeito (nenhuma RPC de efeito, nenhuma gravação,
 * nada no Storage, nada ao provedor ou à IA).
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { makeSupabaseMock } from "../setup/supabase-mock";

const estado = vi.hoisted(() => ({
  upload: vi.fn(),
  aiChat: vi.fn(),
  adminFrom: vi.fn(),
}));

vi.mock("@tanstack/react-start", () => ({
  createServerFn: () => {
    let validar: (d: unknown) => unknown = (d) => d;
    const b = {
      middleware: () => b,
      validator: (v: (d: unknown) => unknown) => {
        validar = v;
        return b;
      },
      handler:
        (h: (a: { data: unknown; context: unknown }) => unknown) =>
        async (a: { data: unknown; context: unknown }) =>
          h({ data: validar(a.data), context: a.context }),
    };
    return b;
  },
}));
vi.mock("@/integrations/supabase/auth-middleware", () => ({ requireSupabaseAuth: {} }));
vi.mock("@/lib/rate-limit.server", () => ({ checkRateLimit: async () => ({ allowed: true }) }));
vi.mock("@/integrations/supabase/client.server", () => ({
  supabaseAdmin: {
    storage: { from: () => ({ upload: (...a: unknown[]) => estado.upload(...a) }) },
    from: (...a: unknown[]) => estado.adminFrom(...a),
  },
}));
vi.mock("@/lib/ai/ai-router.server", () => ({ aiChat: (...a: unknown[]) => estado.aiChat(...a) }));
vi.mock("@/lib/sofia-barber.server", () => ({
  sofiaBarberReply: (...a: unknown[]) => estado.aiChat(...a),
}));

import { sendWhatsAppReply, markConversationRead } from "@/lib/whatsapp-inbox.functions";
import { assumeConversation, releaseConversation } from "@/lib/conversation-handoff.functions";
import { sendWhatsAppMedia } from "@/lib/whatsapp-media.functions";
import { suggestConversationReply } from "@/lib/conversation-copilot.functions";
import {
  pauseConversationAi,
  sendSofiaWhatsAppVoiceTest,
  testSofiaBarberReply,
} from "@/lib/sofia-barber.functions";
import { analyzeContactAI } from "@/lib/contact-ai.functions";
import {
  RECUSA_CONFERENCIA,
  RECUSA_OUTRA_LOJA,
  RECUSA_SEM_EQUIPE,
} from "@/lib/whatsapp-conversa-da-loja";

const LOJA_A = "3a674076-695b-4c1c-8350-96920ad25824";
const LOJA_B = "5e922af7-e7c2-4ec3-a2e9-8a6a881e79cb";
const CONVERSA_B = "16b8b789-17de-461b-b6a2-b6e4e5b5e52b";
const CONVERSA_A = "26c8c789-27de-461b-b6a2-b6e4e5b5e52c";
const PEDIDO = "0b8a6f7e-1c2d-4e5f-8a9b-0c1d2e3f4a5b";
const USUARIO = "user-das-duas-lojas";

type Fn = (a: { data: unknown; context: unknown }) => Promise<unknown>;
const chamar = (fn: unknown, data: Record<string, unknown>, supabase: unknown) =>
  (fn as Fn)({ data, context: { supabase, userId: USUARIO } });

/** o usuário é da equipe das lojas em `equipe` (ou a conferência falha) */
function banco(equipe: string[] | "erro") {
  return makeSupabaseMock(
    {
      whatsapp_conversations: [
        {
          id: CONVERSA_A,
          shop_id: LOJA_A,
          phone: "5511900000001",
          contact_name: "A",
          ai_memory_summary: null,
        },
        {
          id: CONVERSA_B,
          shop_id: LOJA_B,
          phone: "5511900000002",
          contact_name: "B",
          ai_memory_summary: null,
        },
      ],
      shops: [{ id: LOJA_A, name: "Loja A" }],
      whatsapp_messages: [],
    },
    {
      rpc: {
        is_shop_staff: (args) =>
          equipe === "erro"
            ? { data: null, error: { message: "falhou" } }
            : { data: equipe.includes((args as { _shop_id: string })._shop_id), error: null },
        assume_conversation: () => null,
        release_conversation: () => null,
        enqueue_whatsapp_reply: () => null,
      },
    },
  );
}

// cada server function, com o pedido mínimo válido para a conversa e a loja
const CASOS: Array<[string, unknown, (conversa: string, loja: string) => Record<string, unknown>]> =
  [
    [
      "enviar texto",
      sendWhatsAppReply,
      (c, l) => ({
        conversationId: c,
        shopId: l,
        clientRequestId: PEDIDO,
        body: "Olá",
      }),
    ],
    ["marcar lida", markConversationRead, (c, l) => ({ conversationId: c, shopId: l })],
    ["assumir", assumeConversation, (c, l) => ({ conversationId: c, shopId: l })],
    ["devolver", releaseConversation, (c, l) => ({ conversationId: c, shopId: l })],
    [
      "mídia",
      sendWhatsAppMedia,
      (c, l) => ({
        conversationId: c,
        shopId: l,
        fileName: "a.png",
        mimeType: "image/png",
        dataBase64:
          "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==",
        kind: "image",
      }),
    ],
    ["sugerir resposta", suggestConversationReply, (c, l) => ({ conversationId: c, shopId: l })],
    [
      "pausar a IA",
      pauseConversationAi,
      (c, l) => ({ conversation_id: c, shop_id: l, minutes: 30 }),
    ],
    [
      "resposta de teste da Sofia",
      testSofiaBarberReply,
      (c, l) => ({ conversation_id: c, shop_id: l }),
    ],
    [
      "análise do contato pela IA",
      analyzeContactAI,
      (c, l) => ({ conversation_id: c, shop_id: l, force: true }),
    ],
  ];

/** nenhum efeito: só a conferência (is_shop_staff) e leituras */
function semEfeito(sb: ReturnType<typeof banco>) {
  expect(sb.chamadasRpc.map((c) => c.nome).filter((n) => n !== "is_shop_staff")).toEqual([]);
  expect(sb.chamadas.filter((c) => c.operacao !== "select")).toEqual([]);
  expect(estado.upload).not.toHaveBeenCalled();
  expect(estado.aiChat).not.toHaveBeenCalled();
}

beforeEach(() => {
  estado.upload.mockReset();
  estado.aiChat.mockReset();
  estado.adminFrom.mockReset();
});

describe("Teste de voz da Sofia: só a equipe operacional da loja", () => {
  const PEDIDO_VOZ = { shop_id: LOJA_A, phone: "11 99999-0000", simulate_audio: true };

  it.each([
    ["membro sem papel operacional (profissional) ou de fora", [LOJA_B], RECUSA_SEM_EQUIPE],
    ["falha ao conferir a equipe", "erro" as const, RECUSA_CONFERENCIA],
  ] as const)("%s: recusa antes de gravar ou enviar", async (_n, equipe, recusa) => {
    const sb = banco(equipe as string[] | "erro");
    await expect(chamar(sendSofiaWhatsAppVoiceTest, PEDIDO_VOZ, sb)).rejects.toThrow(recusa);
    expect(sb.chamadasRpc.map((c) => c.nome)).toEqual(["is_shop_staff"]);
    expect(sb.chamadasRpc[0].args).toEqual({ _shop_id: LOJA_A, _user_id: USUARIO });
    // nada pela chave de serviço: nem conversa, nem mensagem, nem a Sofia
    expect(estado.adminFrom).not.toHaveBeenCalled();
    expect(estado.aiChat).not.toHaveBeenCalled();
    // a conferência não passa mais por shop_members (que aceitava qualquer papel)
    expect(sb.chamadas.filter((c) => c.tabela === "shop_members")).toEqual([]);
  });

  it("sem a loja no pedido: recusa antes do banco", async () => {
    const sb = banco([LOJA_A]);
    const { shop_id: _s, ...semLoja } = PEDIDO_VOZ;
    await expect(chamar(sendSofiaWhatsAppVoiceTest, semLoja, sb)).rejects.toThrow();
    expect(sb.chamadasRpc).toEqual([]);
    expect(estado.adminFrom).not.toHaveBeenCalled();
  });
});

describe("WhatsApp: a conversa tem de ser da loja que a tela opera", () => {
  it.each(CASOS)(
    "%s: conversa da loja B pela tela da loja A é recusada, sem efeito",
    async (_n, fn, pedido) => {
      // o usuário é da equipe das DUAS lojas: só a conferência por loja barra
      const sb = banco([LOJA_A, LOJA_B]);
      await expect(chamar(fn, pedido(CONVERSA_B, LOJA_A), sb)).rejects.toThrow(RECUSA_OUTRA_LOJA);
      semEfeito(sb);
    },
  );

  it.each(CASOS)(
    "%s: quem não é da equipe da loja é recusado, sem efeito",
    async (_n, fn, pedido) => {
      const sb = banco([LOJA_B]);
      await expect(chamar(fn, pedido(CONVERSA_A, LOJA_A), sb)).rejects.toThrow(RECUSA_SEM_EQUIPE);
      semEfeito(sb);
      // nem chega a procurar a conversa (não revela se ela existe)
      expect(sb.chamadas.filter((c) => c.tabela === "whatsapp_conversations")).toEqual([]);
    },
  );

  it.each(CASOS)("%s: falha ao conferir a equipe fecha a porta", async (_n, fn, pedido) => {
    const sb = banco("erro");
    await expect(chamar(fn, pedido(CONVERSA_A, LOJA_A), sb)).rejects.toThrow(RECUSA_CONFERENCIA);
    semEfeito(sb);
  });

  it.each(CASOS)("%s: sem a loja no pedido, recusa antes do banco", async (_n, fn, pedido) => {
    const sb = banco([LOJA_A]);
    const { shopId: _s, shop_id: _s2, ...semLoja } = pedido(CONVERSA_A, LOJA_A);
    await expect(chamar(fn, semLoja, sb)).rejects.toThrow();
    expect(sb.chamadasRpc).toEqual([]);
    expect(sb.chamadas).toEqual([]);
  });

  it.each([
    ["assumir", assumeConversation, "assume_conversation"],
    ["devolver", releaseConversation, "release_conversation"],
  ] as const)(
    "%s: conversa da própria loja, pela equipe dela, segue para a RPC",
    async (_n, fn, rpc) => {
      const sb = banco([LOJA_A]);
      await expect(chamar(fn, { conversationId: CONVERSA_A, shopId: LOJA_A }, sb)).resolves.toEqual(
        {
          ok: true,
        },
      );
      expect(sb.chamadasRpc.map((c) => c.nome)).toEqual(["is_shop_staff", rpc]);
      expect(sb.chamadasRpc[0].args).toEqual({ _shop_id: LOJA_A, _user_id: USUARIO });
    },
  );
});
