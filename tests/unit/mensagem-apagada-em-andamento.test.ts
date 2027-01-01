/**
 * "Apagar para todos" com trabalho ainda em andamento (1.301). A 003369 tira o conteúdo do que já está gravado;
 * aqui o aviso chega com a mensagem ainda a caminho, reentregue, sendo transcrita ou sendo analisada. O banco
 * simulado faz o que as migrações fazem: chave única (shop_id, external_id) e a rotina que marca apagada_em.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

import { makeSupabaseMock } from "../setup/supabase-mock";

const e = vi.hoisted(() => ({
  sb: null as null | ReturnType<typeof import("../setup/supabase-mock").makeSupabaseMock>,
  ouvir: vi.fn(async (): Promise<string> => ""),
  analisar: vi.fn(async () => ({ ok: true as const, text: "" })),
  aoModelo: [] as string[],
}));

vi.mock("@tanstack/react-start", () => ({
  createServerFn: () => {
    const b = {
      middleware: () => b,
      validator: () => b,
      handler: (h: unknown) => h,
    };
    return b;
  },
}));
vi.mock("@/integrations/supabase/auth-middleware", () => ({ requireSupabaseAuth: {} }));
vi.mock("@/integrations/supabase/client.server", () => ({
  get supabaseAdmin() {
    return e.sb;
  },
}));
vi.mock("@/lib/infra/logger", () => ({
  logger: { error: vi.fn(), info: vi.fn(), warn: vi.fn(), debug: vi.fn() },
}));
vi.mock("@/lib/infra/rate-limit.server", () => ({
  checkRateLimit: async () => ({ allowed: true }),
  getClientIp: () => "127.0.0.1",
  tooManyRequests: () => new Response("rate", { status: 429 }),
}));
vi.mock("@/lib/atendimento/stt.server", () => ({ transcribeWhatsAppAudio: e.ouvir }));
vi.mock("@/lib/sofia/teto-da-ia.server", async (original) => ({
  ...(await original<typeof import("@/lib/sofia/teto-da-ia.server")>()),
  podeTranscreverNaEntrada: async () => true,
  contarUsoDaIa: async () => "liberado",
  recusaDaAnalise: async () => null,
}));
vi.mock("@/lib/sofia/ai/ai-router.server", () => ({
  aiChat: e.analisar,
  getModelForTask: vi.fn(() => ({})),
  getProviderChain: vi.fn(() => [{ id: "openai", apiKey: "x", models: { fast: "m" } }]),
}));
vi.mock("ai", async (original) => ({
  ...(await original<typeof import("ai")>()),
  generateText: vi.fn(async (pedido: { messages: unknown }) => {
    e.aoModelo.push(JSON.stringify(pedido.messages));
    return { text: "Certo.", steps: [], toolResults: [], finishReason: "stop" };
  }),
}));
vi.mock("@/lib/atendimento/evolution.server", async (original) => ({
  ...(await original<typeof import("@/lib/atendimento/evolution.server")>()),
  // como o de verdade: a última conferência vem logo antes do POST
  sendTextForShop: vi.fn(
    async (
      _s: string,
      _t: string,
      _x: string,
      o?: { antesDoPost?: () => Promise<string | null> },
    ) => {
      const pulo = await o?.antesDoPost?.();
      return pulo ? { sent: false, skipped: pulo } : { sent: true, externalId: "resp-1" };
    },
  ),
}));
vi.mock("@/lib/atendimento/ficha-pelo-whatsapp.server", async (original) => ({
  ...(await original<typeof import("@/lib/atendimento/ficha-pelo-whatsapp.server")>()),
  fichaPeloWhatsApp: vi.fn(async () => ({
    ficha: null,
    nacional: "11999990000",
    podeCriar: false,
    ambiguo: false,
    erro: null,
  })),
}));

import { analyzeContactAI } from "@/lib/atendimento/contact-ai.functions";
import { sendTextForShop } from "@/lib/atendimento/evolution.server";
import { Route } from "@/routes/api/public/evolution-webhook/$instanceId";
import { sofiaBarberReply } from "@/lib/sofia/sofia-barber.server";

const LOJA = "11111111-1111-4111-8111-111111111111";
const CONVERSA = "22222222-2222-4222-8222-222222222222";
/** o nome que sai do id do estabelecimento (instanciaDaLoja) */
const INSTANCIA = "dz23_111111111111411181111111";
const SEGREDO = "segredo-de-teste-0123456789";
const FONE = "5511999990000";
const SEGREDOS_DO_CLIENTE = "tenho uma coisa que so eu sei";

type Linha = Record<string, unknown>;
const enfileiradas: string[] = [];
const mensagens = () => e.sb!.tabelas.whatsapp_messages as Linha[];
const conversa = () => (e.sb!.tabelas.whatsapp_conversations as Linha[])[0]!;
const tudoGravado = () => JSON.stringify([mensagens(), conversa()]);

/** 003369: tira o conteúdo do que já está gravado; devolve quantas marcou. */
function apagarParaTodos(a: unknown) {
  const { _shop_id, _external_id } = a as { _shop_id: string; _external_id: string };
  const achadas = mensagens().filter(
    (m) => m.shop_id === _shop_id && m.external_id === _external_id && !m.apagada_em,
  );
  for (const m of achadas) {
    Object.assign(m, { body: null, media_url: null, apagada_em: "2026-12-29T12:00:00.000Z" });
    Object.assign(conversa(), {
      last_message_preview: "Mensagem apagada",
      ai_memory_summary: null,
    });
  }
  return { data: achadas.length, error: null };
}

/** persist_whatsapp_message_with_sofia_outbox: ON CONFLICT (shop_id, external_id) DO NOTHING. */
function guardar(a: unknown) {
  const p = a as Record<string, string | null>;
  if (p.p_sofia_idempotency_key) enfileiradas.push(p.p_sofia_idempotency_key);
  const ja = mensagens().find(
    (m) => m.shop_id === p.p_shop_id && m.external_id === p.p_external_id,
  );
  if (!ja) {
    mensagens().push({
      id: `m-${mensagens().length + 1}`,
      shop_id: p.p_shop_id,
      conversation_id: p.p_conversation_id,
      direction: p.p_direction,
      body: p.p_body,
      media_type: p.p_media_type,
      external_id: p.p_external_id,
      apagada_em: null,
      created_at: "2026-12-29T11:00:00.000Z",
    });
    conversa().last_message_preview = p.p_body ?? "[mídia]";
  }
  return {
    data: [{ message_id: "m", message_inserted: !ja, outbox_id: "o", outbox_enqueued: !ja }],
    error: null,
  };
}

function montar(gravadas: Linha[] = [], previa = "bom dia") {
  e.sb = makeSupabaseMock(
    {
      shops: [
        {
          id: LOJA,
          name: "Studio X",
          whatsapp_instance_name: INSTANCIA,
          timezone: "America/Sao_Paulo",
          ai_auto_reply_enabled: true,
        },
      ],
      shop_secrets: [{ shop_id: LOJA, evolution_webhook_secret: SEGREDO }],
      shop_members: [{ shop_id: LOJA, user_id: "dona", role: "owner" }],
      whatsapp_conversations: [
        {
          id: CONVERSA,
          shop_id: LOJA,
          phone: FONE,
          contact_name: "Cliente",
          client_id: null,
          status: "open",
          human_requested: false,
          assigned_to: null,
          ai_paused_until: null,
          ai_last_analyzed_at: null,
          ai_memory_summary: null,
          last_message_preview: previa,
        },
      ],
      whatsapp_messages: gravadas,
      appointments: [],
      services: [],
      professionals: [],
      business_hours: [],
      brizu_horarios_especiais: [],
      barber_schedule_blocks: [],
      whatsapp_message_logs: [],
      integration_logs: [],
    },
    {
      gravar: true,
      unicas: { whatsapp_messages: [["shop_id", "external_id"]] },
      rpc: {
        brizu_apagar_mensagem_para_todos: apagarParaTodos,
        persist_whatsapp_message_with_sofia_outbox: guardar,
        brizu_numero_bloqueado: () => ({ data: false, error: null }),
        brizu_resposta_a_conferir: () => ({ data: false, error: null }),
        brizu_recurso_liberado: () => ({ data: true, error: null }),
        rate_limit_check: () => [{ allowed: true, current_count: 1, retry_after: 0 }],
        is_shop_staff: () => ({ data: true, error: null }),
      },
    },
  );
}

type Post = (c: { request: Request; params: { instanceId: string } }) => Promise<Response>;
const post = (Route.options as unknown as { server: { handlers: { POST: Post } } }).server.handlers
  .POST;

async function avisar(event: string, data: unknown, esperado = 200) {
  const resposta = await post({
    request: new Request(`http://localhost/api/public/evolution-webhook/${INSTANCIA}`, {
      method: "POST",
      headers: { Authorization: `Bearer ${SEGREDO}`, "Content-Type": "application/json" },
      body: JSON.stringify({ event, instance: INSTANCIA, data }),
    }),
    params: { instanceId: INSTANCIA },
  });
  expect(resposta.status).toBe(esperado);
}

const chave = (id: string, fromMe = false) => ({ id, remoteJid: `${FONE}@s.whatsapp.net`, fromMe });
const apagar = (id: string, fromMe = false) =>
  avisar("messages.delete", { ...chave(id, fromMe), status: "DELETED" });
const entregar = (id: string, message: Record<string, unknown>, fromMe = false) =>
  avisar("messages.upsert", { messages: [{ key: chave(id, fromMe), message }] });
const texto = { conversation: SEGREDOS_DO_CLIENTE };
const audio = { audioMessage: { mimetype: "audio/ogg" } };
const apagadaNoBanco = (extra: Linha = {}): Linha => ({
  id: "m-1",
  shop_id: LOJA,
  conversation_id: CONVERSA,
  direction: "inbound",
  body: null,
  media_type: null,
  external_id: "wamid-1",
  apagada_em: "2026-12-29T12:00:00.000Z",
  created_at: "2026-12-29T11:00:00.000Z",
  ...extra,
});

beforeEach(() => {
  vi.clearAllMocks();
  e.aoModelo.length = 0;
  enfileiradas.length = 0;
  e.ouvir.mockResolvedValue(SEGREDOS_DO_CLIENTE);
  montar();
});

describe("o aviso de apagamento passa na frente da mensagem", () => {
  it("a entrega que chega depois não grava o texto em lugar nenhum", async () => {
    await apagar("wamid-1");
    await entregar("wamid-1", texto);
    expect(tudoGravado()).not.toContain(SEGREDOS_DO_CLIENTE);
    expect(mensagens()).toMatchObject([{ external_id: "wamid-1", body: null }]);
    expect(mensagens()[0]!.apagada_em).toBeTruthy();
    expect(conversa().last_message_preview).toBe("Mensagem apagada");
  });

  it("da primeira mensagem de um contato novo: ela também não entra depois", async () => {
    e.sb!.tabelas.whatsapp_conversations!.length = 0;
    await apagar("wamid-1");
    await entregar("wamid-1", texto);
    expect(JSON.stringify(mensagens())).not.toContain(SEGREDOS_DO_CLIENTE);
    expect(mensagens()).toMatchObject([{ external_id: "wamid-1", direction: "inbound" }]);
  });

  it("do que o estabelecimento enviou pelo aparelho: a entrega atrasada não grava", async () => {
    await apagar("wamid-1", true);
    await entregar("wamid-1", texto, true);
    expect(tudoGravado()).not.toContain(SEGREDOS_DO_CLIENTE);
    expect(mensagens()).toMatchObject([{ direction: "outbound", status: "sent" }]);
  });

  it("@lid sem o número no aviso: pede o reenvio, e o reenvio apaga a que chegou no intervalo", async () => {
    const lid = { id: "wamid-1", remoteJid: "123456789012345@lid", fromMe: false };
    await avisar("messages.delete", { ...lid, status: "DELETED" }, 503);
    await avisar("messages.upsert", {
      messages: [{ key: { ...lid, remoteJidAlt: `${FONE}@s.whatsapp.net` }, message: texto }],
    });
    await avisar("messages.delete", { ...lid, status: "DELETED" });
    expect(mensagens()).toMatchObject([{ external_id: "wamid-1", body: null }]);
    expect(tudoGravado()).not.toContain(SEGREDOS_DO_CLIENTE);
    // o aviso repetido de uma já apagada não volta a pedir reenvio
    await avisar("messages.delete", { ...lid, status: "DELETED" });
  });

  it("de grupo, que nunca é gravado: responde 200, sem pedir reenvio", async () => {
    await avisar("messages.delete", { id: "g-1", remoteJid: "1203@g.us", fromMe: false });
    expect(mensagens()).toEqual([]);
  });

  it("apagada no mesmo lote: a mensagem anterior continua indo para a Sofia", async () => {
    montar([apagadaNoBanco({ external_id: "wamid-2" })]);
    await avisar("messages.upsert", {
      messages: [
        { key: chave("wamid-1"), message: { conversation: "tem horario amanha?" } },
        { key: chave("wamid-2"), message: texto },
      ],
    });
    expect(enfileiradas).toEqual([`evolution:${INSTANCIA}:wamid-1`]);
  });
});

describe("reentrega e transcrição de mensagem apagada", () => {
  it("a reentrega não devolve o texto à prévia", async () => {
    montar([apagadaNoBanco()], "Mensagem apagada");
    await entregar("wamid-1", texto);
    expect(conversa().last_message_preview).toBe("Mensagem apagada");
    expect(tudoGravado()).not.toContain(SEGREDOS_DO_CLIENTE);
  });

  it("o áudio já apagado não vai ao provedor", async () => {
    montar([apagadaNoBanco({ media_type: "audio" })], "Mensagem apagada");
    await entregar("wamid-1", audio);
    expect(e.ouvir).not.toHaveBeenCalled();
  });

  it("apagado durante a transcrição: o texto ouvido não fica gravado", async () => {
    e.ouvir.mockImplementation(async () => {
      await apagar("wamid-1");
      return SEGREDOS_DO_CLIENTE;
    });
    await entregar("wamid-1", audio);
    expect(tudoGravado()).not.toContain(SEGREDOS_DO_CLIENTE);
  });
});

describe("Sofia", () => {
  it("mensagem apagada antes da vez dela: o áudio não é ouvido nem vai ao modelo", async () => {
    montar([apagadaNoBanco({ media_type: "audio" })]);
    await sofiaBarberReply(LOJA, CONVERSA, "m-1");
    expect(e.ouvir).not.toHaveBeenCalled();
    expect(e.aoModelo).toEqual([]);
  });

  it("apagada enquanto o áudio era ouvido: o texto não vai ao modelo", async () => {
    montar([apagadaNoBanco({ media_type: "audio", apagada_em: null })]);
    e.ouvir.mockImplementation(async () => {
      await apagar("wamid-1");
      return SEGREDOS_DO_CLIENTE;
    });
    await sofiaBarberReply(LOJA, CONVERSA, "m-1");
    expect(e.ouvir).toHaveBeenCalled();
    expect(e.aoModelo.join()).not.toContain(SEGREDOS_DO_CLIENTE);
    expect(tudoGravado()).not.toContain(SEGREDOS_DO_CLIENTE);
  });

  it("apagada enquanto o modelo escrevia: a resposta não é enviada", async () => {
    montar([apagadaNoBanco({ body: SEGREDOS_DO_CLIENTE, apagada_em: null })]);
    const { generateText } = await import("ai");
    vi.mocked(generateText).mockImplementationOnce((async () => {
      await apagar("wamid-1");
      return { text: "Certo.", steps: [], toolResults: [], finishReason: "stop" };
    }) as never);
    const r = await sofiaBarberReply(LOJA, CONVERSA, "m-1");
    expect(r).toMatchObject({ ok: false, skipped: "mensagem_apagada" });
    await expect(vi.mocked(sendTextForShop).mock.results[0]!.value).resolves.toMatchObject({
      sent: false,
    });
  });
});

describe("análise da conversa", () => {
  it("apagada enquanto o modelo pensava: o resumo não é regravado", async () => {
    montar([apagadaNoBanco({ body: SEGREDOS_DO_CLIENTE, apagada_em: null })]);
    e.analisar.mockImplementation(async () => {
      await apagar("wamid-1");
      return {
        ok: true as const,
        text: JSON.stringify({
          score: 50,
          temperatura: "warm",
          tier: "bronze",
          resumo: `Disse: ${SEGREDOS_DO_CLIENTE}`,
        }),
      };
    });
    const analisar = analyzeContactAI as unknown as (a: unknown) => Promise<unknown>;
    await analisar({
      data: { conversation_id: CONVERSA, shop_id: LOJA, force: true },
      context: { userId: "dona", supabase: e.sb },
    });
    expect(e.analisar).toHaveBeenCalled();
    expect(conversa().ai_memory_summary).toBeNull();
  });

  it("apagada uma mensagem antiga, fora das lidas: o resumo que a repete não fica", async () => {
    const recentes = Array.from({ length: 20 }, (_, i) =>
      apagadaNoBanco({
        id: `m-r${i}`,
        external_id: `r-${i}`,
        body: "oi",
        apagada_em: null,
        created_at: `2026-12-29T11:30:${String(i).padStart(2, "0")}.000Z`,
      }),
    );
    montar([apagadaNoBanco({ body: SEGREDOS_DO_CLIENTE, apagada_em: null }), ...recentes]);
    e.analisar.mockImplementation(async () => {
      await apagar("wamid-1");
      return {
        ok: true as const,
        text: JSON.stringify({ score: 50, temperatura: "warm", tier: "bronze", resumo: "Disse." }),
      };
    });
    const analisar = analyzeContactAI as unknown as (a: unknown) => Promise<unknown>;
    await analisar({
      data: { conversation_id: CONVERSA, shop_id: LOJA, force: true },
      context: { userId: "dona", supabase: e.sb },
    });
    expect(conversa().ai_memory_summary).toBeNull();
  });
});
