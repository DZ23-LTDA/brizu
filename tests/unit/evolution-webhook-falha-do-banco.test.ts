/**
 * Webhook da Evolution com o banco falhando: a falha é 5xx (a Evolution manda de
 * novo), nunca 401 nem 200, e o pedido do cliente (atendente, SAIR, situação da
 * mensagem) não se perde calado.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

import { makeSupabaseMock, type OpcoesSupabaseMock } from "../setup/supabase-mock";

const e = vi.hoisted(() => ({
  sb: null as null | ReturnType<typeof import("../setup/supabase-mock").makeSupabaseMock>,
  enviar: vi.fn(async () => ({ sent: true, externalId: "resp-1" })),
}));

vi.mock("@/integrations/supabase/client.server", () => ({
  get supabaseAdmin() {
    return e.sb;
  },
}));
vi.mock("@/lib/infra/logger", () => ({
  logger: { error: vi.fn(), info: vi.fn(), warn: vi.fn(), debug: vi.fn() },
}));
vi.mock("@/lib/infra/observability.server", () => ({ reportError: vi.fn() }));
vi.mock("@/lib/infra/rate-limit.server", () => ({
  checkRateLimit: async () => ({ allowed: true }),
  getClientIp: () => "127.0.0.1",
  tooManyRequests: () => new Response("rate", { status: 429 }),
}));
vi.mock("@/lib/atendimento/evolution.server", () => ({ sendTextForShop: e.enviar }));
vi.mock("@/lib/atendimento/whatsapp-hub.server", () => ({
  sendText: async () => ({ status: "sent", id: "resp-sair" }),
}));

import { Route } from "@/routes/api/public/evolution-webhook/$instanceId";

const LOJA = "11111111-1111-4111-8111-111111111111";
const CONVERSA = "22222222-2222-4222-8222-222222222222";
const INSTANCIA = "dz23_111111111111411181111111";
const SEGREDO = "segredo-de-teste-0123456789";
const FONE = "5511999990000";
const FORA = { message: "banco fora", code: "57014" };

type Linha = Record<string, unknown>;
const tabela = (nome: string) => e.sb!.tabelas[nome] as Linha[];
const conversa = () => tabela("whatsapp_conversations")[0]!;

function banco(opcoes: Partial<OpcoesSupabaseMock> = {}) {
  e.sb = makeSupabaseMock(
    {
      shops: [{ id: LOJA, whatsapp_instance_name: INSTANCIA }],
      shop_secrets: [{ shop_id: LOJA, evolution_webhook_secret: SEGREDO }],
      whatsapp_conversations: [],
      whatsapp_messages: [],
      whatsapp_message_logs: [],
      platform_notifications: [],
    },
    {
      gravar: true,
      padroes: { whatsapp_conversations: { id: CONVERSA } },
      ...opcoes,
      rpc: {
        brizu_numero_bloqueado: () => false,
        brizu_resposta_a_conferir: () => false,
        brizu_confirmar_presenca: () => ({ resultado: "nada" }),
        brizu_recurso_liberado: () => true,
        brizu_sair_das_ofertas: () => ({ resultado: "registrado", loja: "Loja" }),
        persist_whatsapp_message_with_sofia_outbox: (a: unknown) => {
          const p = a as Record<string, unknown>;
          const ja = tabela("whatsapp_messages").some((m) => m.external_id === p.p_external_id);
          if (!ja) {
            const nova = { shop_id: p.p_shop_id, external_id: p.p_external_id };
            tabela("whatsapp_messages").push(nova);
          }
          return [{ message_id: "m-1", message_inserted: !ja, outbox_id: "o-1" }];
        },
        ...opcoes.rpc,
      },
    },
  );
}

const POST = (
  Route as unknown as {
    options: {
      server: {
        handlers: {
          POST: (c: { request: Request; params: { instanceId: string } }) => Promise<Response>;
        };
      };
    };
  }
).options.server.handlers.POST;

const entregar = async (event: string, data: unknown, segredo = SEGREDO) =>
  (
    await POST({
      request: new Request("http://x/api/public/evolution-webhook/" + INSTANCIA, {
        method: "POST",
        headers: { authorization: `Bearer ${segredo}` },
        body: JSON.stringify({ event, data }),
      }),
      params: { instanceId: INSTANCIA },
    })
  ).status;

const mensagem = (texto: string) =>
  entregar("messages.upsert", {
    key: { id: "WA1", remoteJid: `${FONE}@s.whatsapp.net`, fromMe: false },
    message: { conversation: texto },
  });

beforeEach(() => {
  e.enviar.mockClear();
  banco();
});

describe("quem é a loja e qual o segredo", () => {
  it.each(["shops.select", "shop_secrets.select"])(
    "%s falha: 500 (reenviar), não 401",
    async (op) => {
      banco({ erros: { [op]: FORA } });
      expect(await mensagem("oi")).toBe(500);
      expect(tabela("whatsapp_messages")).toHaveLength(0);
    },
  );

  it("com o banco respondendo, segredo errado continua 401", async () => {
    expect(await entregar("messages.upsert", {}, "outro")).toBe(401);
  });
});

describe("pedido de atendente", () => {
  it("marca a conversa e confirma ao cliente", async () => {
    expect(await mensagem("quero falar com o suporte")).toBe(200);
    expect(conversa().human_requested).toBe(true);
    expect(e.enviar).toHaveBeenCalledOnce();
  });

  it("a marcação falha: 500, nada é gravado nem prometido, e o reenvio faz tudo", async () => {
    banco({ erros: { "whatsapp_conversations.update": FORA } });
    expect(await mensagem("quero falar com o suporte")).toBe(500);
    expect(tabela("whatsapp_messages")).toHaveLength(0);
    expect(e.enviar).not.toHaveBeenCalled();

    banco();
    expect(await mensagem("quero falar com o suporte")).toBe(200);
    expect(conversa().human_requested).toBe(true);
    expect(e.enviar).toHaveBeenCalledOnce();
  });

  it("entrega repetida de mensagem já guardada não marca de novo o que a equipe resolveu", async () => {
    await mensagem("quero falar com o suporte");
    conversa().human_requested = false;
    expect(await mensagem("quero falar com o suporte")).toBe(200);
    expect(conversa().human_requested).toBe(false);
    expect(e.enviar).toHaveBeenCalledOnce();
  });

  it("não dá para saber se a mensagem é nova: 500", async () => {
    banco({ erros: { "whatsapp_messages.select": FORA } });
    expect(await mensagem("quero falar com o suporte")).toBe(500);
  });
});

describe("SAIR que o banco não grava", () => {
  const falha = { rpc: { brizu_sair_das_ofertas: () => ({ data: null, error: FORA }) } };

  it("tenta três vezes, chama a equipe e pede o reenvio, sem dizer que saiu", async () => {
    const sair = vi.fn(() => ({ data: null, error: FORA }));
    banco({ rpc: { brizu_sair_das_ofertas: sair } });
    expect(await mensagem("sair")).toBe(500);
    expect(sair).toHaveBeenCalledTimes(3);
    expect(tabela("whatsapp_messages")).toHaveLength(1);
    expect(conversa()).toMatchObject({ human_requested: true });
    expect(conversa().aviso_para_equipe).toMatch(/sair das ofertas/);
    expect(tabela("whatsapp_message_logs").map((l) => l.kind)).toContain(
      "marketing:opt_out_falhou",
    );
  });

  it("o reenvio grava e responde", async () => {
    banco(falha);
    await mensagem("sair");
    const sair = vi.fn(() => ({ resultado: "registrado", loja: "Loja" }));
    banco({ rpc: { brizu_sair_das_ofertas: sair } });
    expect(await mensagem("sair")).toBe(200);
    expect(sair).toHaveBeenCalledOnce();
  });

  it("falha passageira não vira erro", async () => {
    let vez = 0;
    banco({
      rpc: {
        brizu_sair_das_ofertas: () =>
          ++vez === 1 ? { data: null, error: FORA } : { resultado: "registrado", loja: "Loja" },
      },
    });
    expect(await mensagem("sair")).toBe(200);
    expect(conversa().aviso_para_equipe).toBeUndefined();
  });

  it("o aviso de antes para a equipe não some", async () => {
    banco(falha);
    tabela("whatsapp_conversations").push({
      id: CONVERSA,
      shop_id: LOJA,
      phone: FONE,
      human_requested: true,
      human_requested_at: "2026-12-30T10:00:00.000Z",
      aviso_para_equipe: "Confirmação não enviada.",
      aviso_para_equipe_em: "2026-12-30T10:00:00.000Z",
    });
    await mensagem("sair");
    expect(conversa().aviso_para_equipe).toMatch(/^Confirmação não enviada\. .*sair das ofertas/);
    expect(conversa().aviso_para_equipe_em).toBe("2026-12-30T10:00:00.000Z");
  });
});

describe("outros eventos que o banco não grava pedem o reenvio", () => {
  it("situação da mensagem", async () => {
    banco({ erros: { "whatsapp_messages.update": FORA } });
    expect(await entregar("messages.update", { keyId: "WA1", status: "READ" })).toBe(500);
  });

  it("nome do contato", async () => {
    banco({ erros: { "whatsapp_conversations.update": FORA } });
    const contatos = [{ id: `${FONE}@s.whatsapp.net`, pushName: "Ana" }];
    expect(await entregar("contacts.upsert", contatos)).toBe(500);
  });
});
