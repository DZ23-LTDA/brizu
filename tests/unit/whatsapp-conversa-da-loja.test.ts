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
  enviarAoProvedor: vi.fn(),
  remover: vi.fn(async (..._a: unknown[]) => ({ error: null })),
  fila: vi.fn((..._a: unknown[]): unknown => ({ data: [], error: null })),
  cancelar: vi.fn((..._a: unknown[]): unknown => ({ data: "cancelado", error: null })),
  abrir: vi.fn((..._a: unknown[]): unknown => null),
  // o arquivo que já está no bucket (para o "já existe")
  baixar: vi.fn(async (..._a: unknown[]): Promise<unknown> => ({ data: null, error: null })),
}));
// o envio ao provedor e o link para ele: só o que a conferência de posse precisa
vi.mock("@/lib/atendimento/whatsapp-media-reference", async (original) => ({
  ...(await original<typeof import("@/lib/atendimento/whatsapp-media-reference")>()),
  createProviderHandoffUrl: async () => "https://provedor.invalid/arquivo",
}));
vi.mock("@/lib/atendimento/evolution.server", () => ({
  sendMediaForShop: (...a: unknown[]) => estado.enviarAoProvedor(...a),
  sendAudioForShop: (...a: unknown[]) => estado.enviarAoProvedor(...a),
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
vi.mock("@/lib/infra/rate-limit.server", () => ({
  checkRateLimit: async () => ({ allowed: true }),
}));
vi.mock("@/integrations/supabase/client.server", () => ({
  supabaseAdmin: {
    storage: {
      from: () => ({
        upload: (...a: unknown[]) => estado.upload(...a),
        remove: (...a: unknown[]) => estado.remover(...a),
        download: (...a: unknown[]) => estado.baixar(...a),
      }),
    },
    from: (...a: unknown[]) => estado.adminFrom(...a),
  },
}));
vi.mock("@/lib/sofia/ai/ai-router.server", () => ({
  aiChat: (...a: unknown[]) => estado.aiChat(...a),
}));
vi.mock("@/lib/sofia/sofia-barber.server", () => ({
  sofiaBarberReply: (...a: unknown[]) => estado.aiChat(...a),
}));

import {
  sendWhatsAppReply,
  markConversationRead,
} from "@/lib/atendimento/whatsapp-inbox.functions";
import {
  assumeConversation,
  releaseConversation,
} from "@/lib/atendimento/conversation-handoff.functions";
import {
  cancelWhatsAppMediaRequest,
  openWhatsAppMediaRequest,
  sendWhatsAppMedia,
} from "@/lib/atendimento/whatsapp-media.functions";
import { suggestConversationReply } from "@/lib/atendimento/conversation-copilot.functions";
import { MIDIA_RECUSADA_PELA_FILA } from "@/lib/atendimento/whatsapp-media-fila-erros";
import {
  pauseConversationAi,
  sendSofiaWhatsAppVoiceTest,
  testSofiaBarberReply,
} from "@/lib/sofia/sofia-barber.functions";
import { analyzeContactAI } from "@/lib/atendimento/contact-ai.functions";
import {
  RECUSA_CONFERENCIA,
  RECUSA_OUTRA_LOJA,
  RECUSA_SEM_EQUIPE,
} from "@/lib/atendimento/whatsapp-conversa-da-loja";

const LOJA_A = "3a674076-695b-4c1c-8350-96920ad25824";
const LOJA_B = "5e922af7-e7c2-4ec3-a2e9-8a6a881e79cb";
const CONVERSA_B = "16b8b789-17de-461b-b6a2-b6e4e5b5e52b";
const CONVERSA_A = "26c8c789-27de-461b-b6a2-b6e4e5b5e52c";
const PEDIDO = "0b8a6f7e-1c2d-4e5f-8a9b-0c1d2e3f4a5b";
const USUARIO = "user-das-duas-lojas";
const IMPRESSAO = "a".repeat(64);
// um PNG de 1 pixel (o mesmo do pedido de mídia abaixo)
const PNG =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";

type Fn = (a: { data: unknown; context: unknown }) => Promise<unknown>;
const chamar = (fn: unknown, data: Record<string, unknown>, supabase: unknown) =>
  (fn as Fn)({ data, context: { supabase, userId: USUARIO } });

/** o pedido de mídia como a RLS mostra a quem o abriu */
type Pedido = {
  id: string;
  conversation_id: string;
  estado: string;
  mime_type: string;
  media_type: string;
};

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
      whatsapp_media_pedidos: [
        {
          id: PEDIDO,
          conversation_id: CONVERSA_A,
          estado: "aberto",
          mime_type: "image/png",
          media_type: "image",
        } satisfies Pedido,
      ],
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
        enqueue_whatsapp_media: (args) => estado.fila(args),
        abrir_pedido_de_midia_whatsapp: (args) => estado.abrir(args),
        // o cancelamento confirmado vai com a sessão de quem pede (o banco
        // confere que o pedido é dela e da loja dela)
        cancelar_pedido_de_midia_whatsapp: (args) => estado.cancelar(args),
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
        pedidoId: PEDIDO,
        fileName: "a.png",
        mimeType: "image/png",
        dataBase64:
          "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==",
      }),
    ],
    [
      "abrir mídia",
      openWhatsAppMediaRequest,
      (c, l) => ({
        conversationId: c,
        shopId: l,
        fileName: "a.png",
        mimeType: "image/png",
        kind: "image",
        sha256: IMPRESSAO,
      }),
    ],
    [
      "descartar mídia",
      cancelWhatsAppMediaRequest,
      (c, l) => ({ conversationId: c, shopId: l, pedidoId: PEDIDO }),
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
  estado.enviarAoProvedor.mockReset();
  estado.remover.mockClear();
  estado.fila.mockReset();
  estado.fila.mockImplementation(() => ({ data: [], error: null }));
  estado.cancelar.mockReset();
  estado.cancelar.mockImplementation(() => ({ data: "cancelado", error: null }));
  estado.abrir.mockReset();
  estado.abrir.mockImplementation(() => ({
    data: [
      {
        pedido_id: PEDIDO,
        novo: true,
        pedido_estado: "aberto",
        nome_do_arquivo: "a.png",
        tipo_mime: "image/png",
        tipo_midia: "image",
        impressao: IMPRESSAO,
      },
    ],
    error: null,
  }));
  estado.baixar.mockReset();
  estado.baixar.mockImplementation(async () => ({
    data: new Blob([Buffer.from(PNG, "base64")]),
    error: null,
  }));
});

describe("Teste de voz da Sofia: só a dona da loja (matriz rodada 2, caso 6)", () => {
  const PEDIDO_VOZ = { shop_id: LOJA_A, phone: "11 99999-0000", simulate_audio: true };
  // a equipe da loja A inteira passa em is_shop_staff; a dona é outra régua (brizu_dona_da_loja)
  const comDona = (dona: boolean | "erro") =>
    makeSupabaseMock(
      { shops: [{ id: LOJA_A, name: "Loja A" }] },
      {
        rpc: {
          is_shop_staff: () => ({ data: true, error: null }),
          brizu_dona_da_loja: () =>
            dona === "erro"
              ? { data: null, error: { message: "falhou" } }
              : { data: dona, error: null },
        },
      },
    );

  it.each([
    ["equipe da loja que não é a dona (admin, gerente, recepção)", false, "only the shop owner"],
    ["falha ao conferir a dona", "erro" as const, "owner check failed"],
  ] as const)("%s: recusa antes de gravar ou enviar", async (_n, dona, recusa) => {
    const sb = comDona(dona);
    await expect(chamar(sendSofiaWhatsAppVoiceTest, PEDIDO_VOZ, sb)).rejects.toThrow(recusa);
    expect(sb.chamadasRpc.map((c) => c.nome)).toEqual(["brizu_dona_da_loja"]);
    expect(sb.chamadasRpc[0].args).toEqual({ _shop_id: LOJA_A, _user_id: USUARIO });
    // nada pela chave de serviço: nem conversa, nem mensagem, nem a Sofia
    expect(estado.adminFrom).not.toHaveBeenCalled();
    expect(estado.aiChat).not.toHaveBeenCalled();
  });

  it("sem a loja no pedido: recusa antes do banco", async () => {
    const sb = comDona(true);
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

  describe("mídia: o pedido mora no banco; só quem assumiu a conversa envia", () => {
    function bancoComPosse(pipeline: string, dono: string | null, pedido?: Partial<Pedido>) {
      const sb = banco([LOJA_A]);
      const conversa = sb.tabelas.whatsapp_conversations!.find((c) => c.id === CONVERSA_A)!;
      conversa.pipeline_status = pipeline;
      conversa.assigned_to = dono;
      if (pedido) Object.assign(sb.tabelas.whatsapp_media_pedidos![0]!, pedido);
      return sb;
    }
    const pedidoMidia = CASOS.find(([n]) => n === "mídia")![2](CONVERSA_A, LOJA_A);
    const CAMINHO = `${LOJA_A}/${CONVERSA_A}/${PEDIDO}`;
    const CANCELAR = { _conversation_id: CONVERSA_A, _pedido_id: PEDIDO };

    it.each([
      ["com a Sofia", "bot_active", null],
      ["assumida por outra pessoa", "human_active", "outra-pessoa"],
    ] as const)(
      "conversa %s: cancelado no banco antes de apagar, sem upload",
      async (_n, pipeline, dono) => {
        const sb = bancoComPosse(pipeline, dono);
        await expect(chamar(sendWhatsAppMedia, pedidoMidia, sb)).rejects.toThrow(
          "Assuma a conversa para enviar arquivos.",
        );
        expect(estado.upload).not.toHaveBeenCalled();
        expect(estado.cancelar).toHaveBeenCalledWith(CANCELAR);
        expect((estado.remover.mock.calls[0] as unknown[])[0]).toEqual([CAMINHO]);
      },
    );

    it("posse mudou, mas o pedido JÁ entrou na fila: confirmado, nada apagado", async () => {
      const sb = bancoComPosse("human_active", "outra-pessoa");
      estado.cancelar.mockImplementation(() => ({ data: "enfileirado", error: null }));
      await expect(chamar(sendWhatsAppMedia, pedidoMidia, sb)).resolves.toEqual({
        ok: true,
        queued: true,
        messageId: PEDIDO,
      });
      expect(estado.upload).not.toHaveBeenCalled();
      expect(estado.remover).not.toHaveBeenCalled();
    });

    it.each([
      ["22023 (dado inválido)", "22023"],
      ["23505 (duplicado)", "23505"],
    ])(
      "recusa definitiva da fila (%s) com o pedido ainda aberto: cancela no banco, apaga o arquivo e não diz 'tente de novo'",
      async (_n, codigo) => {
        const sb = bancoComPosse("human_active", USUARIO);
        estado.upload.mockResolvedValue({ error: null });
        estado.fila.mockImplementationOnce(() => ({
          data: null,
          error: { code: codigo, message: "recusado" },
        }));
        estado.cancelar.mockImplementation(() => ({ data: "cancelado", error: null }));
        await expect(chamar(sendWhatsAppMedia, pedidoMidia, sb)).rejects.toThrow(
          MIDIA_RECUSADA_PELA_FILA,
        );
        expect(estado.cancelar).toHaveBeenCalledWith(CANCELAR);
        expect((estado.remover.mock.calls[0] as unknown[])[0]).toEqual([CAMINHO]);
        expect(MIDIA_RECUSADA_PELA_FILA).not.toMatch(/tente de novo/);
      },
    );

    it.each([
      ["22023", "22023"],
      ["23505", "23505"],
    ])(
      "recusa da fila (%s) com o pedido JÁ enfileirado: confirmado como enviado, nada apagado",
      async (_n, codigo) => {
        const sb = bancoComPosse("human_active", USUARIO);
        estado.upload.mockResolvedValue({ error: null });
        estado.fila.mockImplementationOnce(() => ({
          data: null,
          error: { code: codigo, message: "recusado" },
        }));
        estado.cancelar.mockImplementation(() => ({ data: "enfileirado", error: null }));
        await expect(chamar(sendWhatsAppMedia, pedidoMidia, sb)).resolves.toEqual({
          ok: true,
          queued: true,
          messageId: PEDIDO,
        });
        expect(estado.remover).not.toHaveBeenCalled();
      },
    );

    it("sem confirmação do cancelamento: não diz 'sem posse' nem apaga (a tela repete)", async () => {
      const sb = bancoComPosse("human_active", "outra-pessoa");
      estado.cancelar.mockImplementation(() => ({ data: null, error: { message: "timeout" } }));
      await expect(chamar(sendWhatsAppMedia, pedidoMidia, sb)).rejects.toThrow(
        "Não foi possível confirmar o envio do arquivo agora. Tente de novo.",
      );
      expect(estado.remover).not.toHaveBeenCalled();
    });

    it("assumida por quem envia: sobe no caminho do pedido e vai para a fila (sem provedor na hora)", async () => {
      const sb = bancoComPosse("human_active", USUARIO);
      estado.upload.mockResolvedValue({ error: null });
      await expect(chamar(sendWhatsAppMedia, pedidoMidia, sb)).resolves.toEqual({
        ok: true,
        queued: true,
        messageId: PEDIDO,
      });
      expect((estado.upload.mock.calls[0] as unknown[])[0]).toBe(CAMINHO);
      expect(estado.fila).toHaveBeenCalledTimes(1);
      expect(estado.fila.mock.calls[0]![0]).toEqual({
        _pedido_id: PEDIDO,
        _mime_type: "image/png",
        _file_name: "a.png",
        _caption: undefined,
      });
      expect(estado.enviarAoProvedor).not.toHaveBeenCalled();
      expect(estado.remover).not.toHaveBeenCalled();
      // a mensagem é gravada pela fila, não aqui
      expect(sb.chamadas.filter((c) => c.operacao !== "select")).toEqual([]);
    });

    it("o arquivo final tem de ser da família do pedido aberto", async () => {
      // o pedido foi aberto como documento; o arquivo final é imagem: recusado
      const sb = bancoComPosse("human_active", USUARIO, {
        mime_type: "application/pdf",
        media_type: "document",
      });
      await expect(chamar(sendWhatsAppMedia, pedidoMidia, sb)).rejects.toThrow(
        "Este não é o arquivo deste envio.",
      );
      expect(estado.upload).not.toHaveBeenCalled();
      expect(estado.fila).not.toHaveBeenCalled();
    });

    it("o conteúdo tem de ser do tipo declarado (PDF chamado de PNG): recusado antes do upload", async () => {
      const sb = bancoComPosse("human_active", USUARIO);
      const pdfComoPng = {
        ...pedidoMidia,
        dataBase64: Buffer.from("%PDF-1.4 conteúdo de documento").toString("base64"),
      };
      await expect(chamar(sendWhatsAppMedia, pdfComoPng, sb)).rejects.toThrow();
      expect(estado.upload).not.toHaveBeenCalled();
      expect(estado.fila).not.toHaveBeenCalled();
    });

    it.each([
      ["já enfileirado: repetição confirmada, sem novo upload", "enfileirado", undefined],
      ["já cancelado: recusa própria", "cancelado", "Este envio foi descartado."],
    ] as const)("pedido %s", async (_n, situacao, erro) => {
      const sb = bancoComPosse("human_active", USUARIO, { estado: situacao });
      const chamada = chamar(sendWhatsAppMedia, pedidoMidia, sb);
      if (erro) await expect(chamada).rejects.toThrow(erro);
      else await expect(chamada).resolves.toMatchObject({ ok: true, messageId: PEDIDO });
      expect(estado.upload).not.toHaveBeenCalled();
      expect(estado.fila).not.toHaveBeenCalled();
    });

    it("pedido de outra conversa (ou que a RLS não mostra): recusado sem upload", async () => {
      const sb = bancoComPosse("human_active", USUARIO, { conversation_id: CONVERSA_B });
      await expect(chamar(sendWhatsAppMedia, pedidoMidia, sb)).rejects.toThrow(
        "Este envio não existe mais.",
      );
      expect(estado.upload).not.toHaveBeenCalled();
    });

    it("posse perdida entre o upload e a fila: cancelado no banco, arquivo removido", async () => {
      const sb = bancoComPosse("human_active", USUARIO);
      estado.upload.mockResolvedValue({ error: null });
      estado.fila.mockImplementation(() => ({
        data: null,
        error: { code: "55000", message: "conversation must be assumed by the current user" },
      }));
      await expect(chamar(sendWhatsAppMedia, pedidoMidia, sb)).rejects.toThrow(
        "Assuma a conversa para enviar arquivos.",
      );
      expect(estado.cancelar).toHaveBeenCalledWith(CANCELAR);
      expect(estado.remover).toHaveBeenCalledTimes(1);
      expect((estado.remover.mock.calls[0] as unknown[])[0]).toEqual([CAMINHO]);
      expect(estado.enviarAoProvedor).not.toHaveBeenCalled();
    });

    it("posse perdida na fila, mas uma repetição concorrente já enfileirou: o arquivo fica", async () => {
      const sb = bancoComPosse("human_active", USUARIO);
      estado.upload.mockResolvedValue({ error: null });
      estado.fila.mockImplementation(() => ({
        data: null,
        error: { code: "55000", message: "conversation must be assumed by the current user" },
      }));
      estado.cancelar.mockImplementation(() => ({ data: "enfileirado", error: null }));
      await expect(chamar(sendWhatsAppMedia, pedidoMidia, sb)).resolves.toMatchObject({
        ok: true,
        messageId: PEDIDO,
      });
      expect(estado.remover).not.toHaveBeenCalled();
    });

    it("pedido descartado no meio (fila recusa): texto próprio, sem cancelar de novo", async () => {
      const sb = bancoComPosse("human_active", USUARIO);
      estado.upload.mockResolvedValue({ error: null });
      estado.fila.mockImplementation(() => ({
        data: null,
        error: { code: "55000", message: "media request cancelled" },
      }));
      await expect(chamar(sendWhatsAppMedia, pedidoMidia, sb)).rejects.toThrow(
        "Este envio foi descartado. Anexe o arquivo de novo para enviar.",
      );
      expect(estado.cancelar).not.toHaveBeenCalled();
      // o Descartar rodou o remove antes do upload terminar: o arquivo que
      // acabou de chegar sai agora, senão fica órfão no bucket
      expect((estado.remover.mock.calls[0] as unknown[])[0]).toEqual([CAMINHO]);
    });

    it("pedido descartado no meio e o remove do Storage falha: a mensagem ao cliente não muda", async () => {
      const sb = bancoComPosse("human_active", USUARIO);
      estado.upload.mockResolvedValue({ error: null });
      estado.fila.mockImplementationOnce(() => ({
        data: null,
        error: { code: "55000", message: "media request cancelled" },
      }));
      estado.remover.mockImplementationOnce(async () => {
        throw new Error("storage indisponível");
      });
      await expect(chamar(sendWhatsAppMedia, pedidoMidia, sb)).rejects.toThrow(
        "Este envio foi descartado. Anexe o arquivo de novo para enviar.",
      );
    });

    it("o mesmo pedido repetido com o MESMO arquivo: o que já subiu é reaproveitado", async () => {
      const sb = bancoComPosse("human_active", USUARIO);
      estado.upload.mockResolvedValue({ error: { message: "The resource already exists" } });
      await expect(chamar(sendWhatsAppMedia, pedidoMidia, sb)).resolves.toMatchObject({
        ok: true,
        messageId: PEDIDO,
      });
      expect(estado.baixar).toHaveBeenCalledWith(CAMINHO);
      expect(estado.upload).toHaveBeenCalledTimes(1);
      expect(estado.fila).toHaveBeenCalledTimes(1);
    });

    it("repetição com OUTRO arquivo: recusada (não sai com os bytes antigos)", async () => {
      const sb = bancoComPosse("human_active", USUARIO);
      estado.upload.mockResolvedValue({ error: { message: "The resource already exists" } });
      estado.baixar.mockImplementation(async () => ({
        data: new Blob([Buffer.from("outro conteúdo")]),
        error: null,
      }));
      await expect(chamar(sendWhatsAppMedia, pedidoMidia, sb)).rejects.toThrow(
        "Este não é o arquivo deste envio.",
      );
      expect(estado.fila).not.toHaveBeenCalled();
    });

    it("falha passageira da fila: o pedido segue aberto e o arquivo fica", async () => {
      const sb = bancoComPosse("human_active", USUARIO);
      estado.upload.mockResolvedValue({ error: null });
      estado.fila.mockImplementation(() => ({
        data: null,
        error: { code: "08006", message: "connection failure" },
      }));
      await expect(chamar(sendWhatsAppMedia, pedidoMidia, sb)).rejects.toThrow(
        "Não foi possível enviar o arquivo agora. Tente de novo.",
      );
      expect(estado.remover).not.toHaveBeenCalled();
      expect(estado.cancelar).not.toHaveBeenCalled();
    });

    it("falha no upload: avisa e não enfileira", async () => {
      const sb = bancoComPosse("human_active", USUARIO);
      estado.upload.mockResolvedValue({ error: { message: "falha de teste" } });
      await expect(chamar(sendWhatsAppMedia, pedidoMidia, sb)).rejects.toThrow(/upload_failed/);
      expect(estado.fila).not.toHaveBeenCalled();
    });

    describe("abrir o pedido (a chave nasce no banco)", () => {
      const abrir = CASOS.find(([n]) => n === "abrir mídia")![2](CONVERSA_A, LOJA_A);

      it("novo: devolve a chave do banco e o tipo que a fila vai usar", async () => {
        const sb = bancoComPosse("human_active", USUARIO);
        await expect(chamar(openWhatsAppMediaRequest, abrir, sb)).resolves.toEqual({
          ok: true,
          pedidoId: PEDIDO,
          novo: true,
          estado: "aberto",
          fileName: "a.png",
          mimeType: "image/png",
          kind: "image",
          sha256: IMPRESSAO,
        });
        expect(estado.abrir).toHaveBeenCalledWith({
          _conversation_id: CONVERSA_A,
          _file_name: "a.png",
          _mime_type: "image/png",
          _media_type: "image",
          _sha256: IMPRESSAO,
          _de_novo: false,
        });
      });

      it("já havia um aberto: ele volta (novo = false), sem segunda chave", async () => {
        const sb = bancoComPosse("human_active", USUARIO);
        estado.abrir.mockImplementation(() => ({
          data: [
            {
              pedido_id: PEDIDO,
              novo: false,
              nome_do_arquivo: "contrato.pdf",
              tipo_mime: "application/pdf",
              tipo_midia: "document",
            },
          ],
          error: null,
        }));
        await expect(chamar(openWhatsAppMediaRequest, abrir, sb)).resolves.toMatchObject({
          pedidoId: PEDIDO,
          novo: false,
          fileName: "contrato.pdf",
        });
      });

      it("abertura atrasada do MESMO arquivo que já entrou na fila: volta como enfileirado", async () => {
        const sb = bancoComPosse("human_active", USUARIO);
        estado.abrir.mockImplementation(() => ({
          data: [
            {
              pedido_id: PEDIDO,
              novo: false,
              pedido_estado: "enfileirado",
              nome_do_arquivo: "a.png",
              tipo_mime: "image/png",
              tipo_midia: "image",
              impressao: IMPRESSAO,
            },
          ],
          error: null,
        }));
        await expect(chamar(openWhatsAppMediaRequest, abrir, sb)).resolves.toMatchObject({
          pedidoId: PEDIDO,
          novo: false,
          estado: "enfileirado",
        });
      });

      it("Enviar de novo (ação explícita) vai ao banco como _de_novo", async () => {
        const sb = bancoComPosse("human_active", USUARIO);
        await chamar(openWhatsAppMediaRequest, { ...abrir, deNovo: true }, sb);
        expect(estado.abrir.mock.calls[0]![0]).toMatchObject({ _de_novo: true });
      });

      it("sem a posse: recusa definitiva", async () => {
        const sb = bancoComPosse("bot_active", null);
        estado.abrir.mockImplementation(() => ({
          data: null,
          error: { code: "55000", message: "conversation must be assumed by the current user" },
        }));
        await expect(chamar(openWhatsAppMediaRequest, abrir, sb)).rejects.toThrow(
          "Assuma a conversa para enviar arquivos.",
        );
      });
    });

    describe("Descartar", () => {
      const descartar = { conversationId: CONVERSA_A, shopId: LOJA_A, pedidoId: PEDIDO };

      it("cancelado no banco (sessão de quem pede) e só então o arquivo sai", async () => {
        const sb = banco([LOJA_A]);
        await expect(chamar(cancelWhatsAppMediaRequest, descartar, sb)).resolves.toEqual({
          ok: true,
          estado: "cancelado",
        });
        expect(estado.cancelar).toHaveBeenCalledWith(CANCELAR);
        expect((estado.remover.mock.calls[0] as unknown[])[0]).toEqual([CAMINHO]);
      });

      it("já estava na fila: nada apagado", async () => {
        const sb = banco([LOJA_A]);
        estado.cancelar.mockImplementation(() => ({ data: "enfileirado", error: null }));
        await expect(chamar(cancelWhatsAppMediaRequest, descartar, sb)).resolves.toEqual({
          ok: true,
          estado: "enfileirado",
        });
        expect(estado.remover).not.toHaveBeenCalled();
      });

      it("pedido de outra pessoa (o banco recusa 42501): nada apagado", async () => {
        const sb = banco([LOJA_A]);
        estado.cancelar.mockImplementation(() => ({
          data: null,
          error: { code: "42501", message: "forbidden" },
        }));
        await expect(chamar(cancelWhatsAppMediaRequest, descartar, sb)).rejects.toThrow(
          "Este envio não existe mais.",
        );
        expect(estado.remover).not.toHaveBeenCalled();
      });
    });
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

describe("IA do atendimento: o provedor não recebe nome completo nem telefone", () => {
  const TEL = "5511988887777";
  // o contato do WhatsApp se chama diferente da ficha
  const comConversa = (contato: string | null = "Maria Aparecida Souza") =>
    makeSupabaseMock(
      {
        whatsapp_conversations: [
          {
            id: CONVERSA_A,
            shop_id: LOJA_A,
            phone: TEL,
            contact_name: contato,
            client_id: "ficha-1",
            ai_memory_summary: "Maria Aparecida Souza liga do 11 98888-7777",
            ai_last_analyzed_at: null,
          },
        ],
        clients: [{ id: "ficha-1", name: "Maria Aparecida Souza" }],
        shops: [{ id: LOJA_A, name: "Loja A" }],
        whatsapp_messages: [
          {
            conversation_id: CONVERSA_A,
            shop_id: LOJA_A,
            direction: "inbound",
            body: "sou Maria Aparecida Souza, telefone (11) 98888-7777",
            media_type: null,
            created_at: "2026-12-01T10:00:00Z",
          },
        ],
      },
      { rpc: { is_shop_staff: () => ({ data: true, error: null }) } },
    );

  it.each([
    ["sugerir resposta", suggestConversationReply, { conversationId: CONVERSA_A, shopId: LOJA_A }],
    [
      "análise do contato",
      analyzeContactAI,
      { conversation_id: CONVERSA_A, shop_id: LOJA_A, force: true },
    ],
  ])("%s", async (_nome, fn, pedido) => {
    estado.aiChat.mockResolvedValue({ ok: false, error: "parada_no_teste" });
    await chamar(fn, pedido, comConversa());
    expect(estado.aiChat).toHaveBeenCalledTimes(1);
    const enviado = JSON.stringify(estado.aiChat.mock.calls[0]![0]);
    expect(enviado).toContain("Maria");
    expect(enviado).not.toContain("Aparecida");
    expect(enviado).not.toMatch(/8888-?7777/);

    for (const contato of [null, "Mari"]) {
      estado.aiChat.mockClear();
      await chamar(fn, pedido, comConversa(contato));
      expect(JSON.stringify(estado.aiChat.mock.calls[0]![0])).not.toContain("Aparecida");
    }
  });
});

describe("análise do contato pela IA: grava antes de gastar", () => {
  const conversa = (erros?: Record<string, { message: string; code?: string }>) =>
    makeSupabaseMock(
      {
        whatsapp_conversations: [
          {
            id: CONVERSA_A,
            shop_id: LOJA_A,
            phone: "5511900000001",
            contact_name: "A",
            client_id: null,
            ai_memory_summary: null,
            ai_last_analyzed_at: null,
          },
        ],
        shops: [{ id: LOJA_A, name: "Loja A" }],
        whatsapp_messages: [
          {
            conversation_id: CONVERSA_A,
            shop_id: LOJA_A,
            direction: "inbound",
            body: "quero marcar",
            media_type: null,
            created_at: "2026-12-01T10:00:00Z",
          },
        ],
      },
      { rpc: { is_shop_staff: () => ({ data: true, error: null }) }, erros },
    );
  const pedido = { conversation_id: CONVERSA_A, shop_id: LOJA_A, force: true };

  it("a sessão não grava na conversa (só SELECT hoje): a IA não é chamada", async () => {
    const sb = conversa({
      "whatsapp_conversations.update": { message: "permission denied", code: "42501" },
    });
    await expect(chamar(analyzeContactAI, pedido, sb)).resolves.toEqual({
      ok: false,
      skipped: "sem_gravacao",
    });
    expect(estado.aiChat).not.toHaveBeenCalled();
  });

  it("com a gravação aceita, a marca vai antes da IA", async () => {
    estado.aiChat.mockResolvedValue({ ok: false, error: "parada_no_teste" });
    const sb = conversa();
    await chamar(analyzeContactAI, pedido, sb);
    const marca = sb.chamadas.findIndex(
      (c) => c.tabela === "whatsapp_conversations" && c.operacao === "update",
    );
    expect(marca).toBeGreaterThanOrEqual(0);
    expect(estado.aiChat).toHaveBeenCalledTimes(1);
  });
});
