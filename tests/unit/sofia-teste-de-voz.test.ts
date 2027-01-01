/**
 * R64, V21: um cliente escreve para o número ENQUANTO a Sofia prepara a resposta do teste de voz. A resposta à
 * fala fingida não pode sair para ele. Roda a Sofia de verdade; só o modelo, a voz e o WhatsApp são simulados.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

import { makeSupabaseMock } from "../setup/supabase-mock";

const e = vi.hoisted(() => ({
  sb: null as null | ReturnType<typeof import("../setup/supabase-mock").makeSupabaseMock>,
  noModelo: null as null | (() => void),
  antesDoEnvio: null as null | (() => void),
  depoisDoTexto: null as null | (() => void),
  textos: [] as string[],
  audios: 0,
  comAgenda: true,
  lido: [] as string[],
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
vi.mock("@/integrations/supabase/client.server", () => ({
  get supabaseAdmin() {
    return e.sb;
  },
}));
vi.mock("@/lib/loja/dona-da-loja.server", () => ({ exigirDonaDaLoja: vi.fn() }));
vi.mock("@/lib/sofia/ai/ai-router.server", () => ({
  getModelForTask: vi.fn(() => ({})),
  getProviderChain: vi.fn(() => [{ id: "openai", apiKey: "x", models: { fast: "m" } }]),
}));
vi.mock("ai", async (original) => ({
  ...(await original<typeof import("ai")>()),
  generateText: vi.fn(async (pedido: { messages: unknown }) => {
    e.lido.push(JSON.stringify(pedido.messages));
    e.noModelo?.();
    return { text: "Tenho às 15h.", steps: [], toolResults: [], finishReason: "stop" };
  }),
}));
type AntesDoPost = () => Promise<string | null>;
vi.mock("@/lib/atendimento/evolution.server", async (original) => ({
  ...(await original<typeof import("@/lib/atendimento/evolution.server")>()),
  // como o envio de verdade: a espera do portão e da instância, a conferência e só então o POST
  sendTextForShop: vi.fn(
    async (_l: string, _p: string, texto: string, opcoes?: { antesDoPost?: AntesDoPost }) => {
      e.antesDoEnvio?.();
      const pulo = opcoes?.antesDoPost ? await opcoes.antesDoPost() : null;
      if (pulo) return { sent: false, skipped: pulo };
      e.textos.push(texto);
      e.depoisDoTexto?.();
      return { sent: true, externalId: "ext-1" };
    },
  ),
  sendAudioForShop: vi.fn(
    async (_l: string, _p: string, _a: string, _f: unknown, antesDoPost?: AntesDoPost) => {
      const pulo = antesDoPost ? await antesDoPost() : null;
      if (pulo) return { sent: false, skipped: pulo };
      e.audios += 1;
      return { sent: true };
    },
  ),
}));
vi.mock("@/lib/atendimento/tts.server", () => ({
  generateSpeechBase64: vi.fn(async () => ({ base64: "voz", mimetype: "audio/mpeg" })),
}));
vi.mock("@/lib/atendimento/ficha-pelo-whatsapp.server", async (original) => ({
  ...(await original<typeof import("@/lib/atendimento/ficha-pelo-whatsapp.server")>()),
  // sem ficha: o número é livre
  fichaPeloWhatsApp: vi.fn(async () => ({
    ficha: null,
    nacional: "11999990000",
    podeCriar: false,
    ambiguo: false,
    erro: null,
  })),
}));

import { sendSofiaWhatsAppVoiceTest } from "@/lib/sofia/sofia-barber.functions";
import { sofiaBarberReply } from "@/lib/sofia/sofia-barber.server";

const LOJA = "11111111-1111-4111-8111-111111111111";
const ALGUEM_ESCREVEU = /escreveu para esse número durante o teste/;
const mensagens = () => e.sb!.tabelas.whatsapp_messages!;
const testar = () =>
  (sendSofiaWhatsAppVoiceTest as unknown as (a: unknown) => Promise<unknown>)({
    data: { shop_id: LOJA, phone: "11999990000" },
    context: { userId: "dona", supabase: {} },
  });
const clienteEscreve = () => {
  if (mensagens().some((m) => m.id === "msg-real")) return;
  mensagens().push({
    id: "msg-real",
    conversation_id: e.sb!.tabelas.whatsapp_conversations![0]!.id,
    shop_id: LOJA,
    direction: "inbound",
    body: "Oi, vocês abrem hoje?",
    external_id: "wamid-1",
    created_at: "2026-12-02T10:00:05.000Z",
  });
};
/** Da conversa, só a mensagem do cliente ficou como recebida: a fila normal responde a ela. */
const soADoClienteFicou = () =>
  expect(mensagens().filter((m) => m.direction === "inbound")).toMatchObject([{ id: "msg-real" }]);

function montar(voz: Record<string, unknown> = {}, erros?: Record<string, { message: string }>) {
  e.sb = makeSupabaseMock(
    {
      shops: [
        {
          id: LOJA,
          name: "Studio X",
          timezone: "America/Sao_Paulo",
          ai_auto_reply_enabled: true,
          ...voz,
        },
      ],
      shop_secrets: [],
      whatsapp_conversations: [],
      whatsapp_messages: [],
      appointments: [],
      services: [],
      professionals: [],
      brizu_horarios_especiais: [],
      business_hours: [],
      barber_schedule_blocks: [],
      whatsapp_message_logs: [],
      integration_logs: [],
    },
    {
      gravar: true,
      erros,
      rpc: {
        rate_limit_check: () => [{ allowed: true, current_count: 1, retry_after: 0 }],
        brizu_numero_bloqueado: () => ({ data: false, error: null }),
        brizu_recurso_liberado: (a) => ({
          data: (a as { _feature: string })._feature === "whatsapp" || e.comAgenda,
          error: null,
        }),
      },
      padroes: {
        whatsapp_conversations: {
          status: "open",
          human_requested: false,
          assigned_to: null,
          ai_paused_until: null,
          client_id: null,
        },
        whatsapp_messages: { external_id: null, created_at: "2026-12-02T10:00:00.000Z" },
      },
    },
  );
}

beforeEach(() => {
  e.noModelo = e.antesDoEnvio = e.depoisDoTexto = null;
  e.audios = 0;
  e.comAgenda = true;
  e.textos.length = e.lido.length = 0;
  montar();
});

describe("teste de voz: um cliente escreve no meio", () => {
  it("ninguém escreve: a resposta do teste sai", async () => {
    await expect(testar()).resolves.toMatchObject({ ok: true });
    expect(e.textos).toEqual(["Tenho às 15h."]);
  });

  it("durante a geração: nada sai, a fala fingida é tirada e a mensagem dele fica", async () => {
    e.noModelo = clienteEscreve;
    await expect(testar()).rejects.toThrow(ALGUEM_ESCREVEU);
    expect(e.textos).toEqual([]);
    soADoClienteFicou();
  });

  it("depois de tudo pronto, na espera do envio: a conferência colada ao POST segura", async () => {
    e.antesDoEnvio = clienteEscreve;
    await expect(testar()).rejects.toThrow(ALGUEM_ESCREVEU);
    expect(e.textos).toEqual([]);
    soADoClienteFicou();
  });

  it("entre o texto e o áudio: o áudio não sai", async () => {
    montar({ ai_voice_enabled: true, ai_voice_mode: "audio_plus_text" });
    e.depoisDoTexto = clienteEscreve;
    await expect(testar()).rejects.toThrow(ALGUEM_ESCREVEU);
    expect(e.audios).toBe(0);
    soADoClienteFicou();
  });

  it("estabelecimento sem agendamento: a frase neutra também é conferida colada ao envio", async () => {
    e.comAgenda = false;
    e.antesDoEnvio = clienteEscreve;
    await expect(testar()).rejects.toThrow(ALGUEM_ESCREVEU);
    expect(e.textos).toEqual([]);
    soADoClienteFicou();
  });

  it("o banco não responde à conferência: na dúvida, nada sai", async () => {
    e.noModelo = () => {
      const doBanco = e.sb!.from.bind(e.sb!);
      vi.spyOn(e.sb!, "from").mockImplementation(((tabela: string) => {
        if (tabela === "whatsapp_messages") throw new Error("fora do ar");
        return doBanco(tabela);
      }) as never);
    };
    await expect(testar()).rejects.toThrow();
    expect(e.textos).toEqual([]);
  });

  it("a limpeza apaga só pelo id que este teste gravou: texto igual do cliente e teste anterior ficam", async () => {
    await testar();
    const anterior = mensagens().find((m) => m.direction === "inbound")!;
    for (const m of mensagens()) m.created_at = "2026-12-01T10:00:00.000Z";
    e.noModelo = () => {
      clienteEscreve();
      // o cliente escreveu exatamente a mesma frase, no mesmo instante
      Object.assign(mensagens().find((m) => m.id === "msg-real")!, {
        body: anterior.body,
        created_at: mensagens().find((m) => m.direction === "inbound" && m !== anterior)!
          .created_at,
      });
    };
    await expect(testar()).rejects.toThrow(ALGUEM_ESCREVEU);
    const recebidas = mensagens().filter((m) => m.direction === "inbound");
    expect(recebidas.map((m) => m.id).sort()).toEqual([anterior.id, "msg-real"].sort());
    const apagou = e.sb!.chamadas.filter((c) => c.operacao === "delete");
    expect(apagou).toHaveLength(1);
    expect(apagou[0]!.filtros).toEqual([["eq", "id", expect.any(String)]]);
  });

  it("a limpeza falha: a fala aparece como teste para a equipe e não entra na próxima resposta", async () => {
    montar({}, { "whatsapp_messages.delete": { message: "fora do ar" } });
    e.noModelo = clienteEscreve;
    await expect(testar()).rejects.toThrow(ALGUEM_ESCREVEU);
    const sobrou = mensagens().find((m) => m.direction === "inbound" && m.id !== "msg-real")!;
    expect(sobrou.body).toMatch(/^\[Teste da Sofia\] /);
    // com external_id, o banco a tomaria como prova de que o dono do número escreveu (migração 2930)
    expect(sobrou.external_id).toBeNull();

    // a mensagem do cliente segue pela fila normal
    e.noModelo = null;
    e.lido.length = 0;
    const conversa = e.sb!.tabelas.whatsapp_conversations![0]!.id as string;
    await expect(sofiaBarberReply(LOJA, conversa, "msg-real")).resolves.toMatchObject({ ok: true });
    expect(e.lido.join()).toContain("vocês abrem hoje");
    expect(e.lido.join()).not.toMatch(/Quero marcar|Teste da Sofia/);
  });

  it("cliente que escreve o rótulo do teste continua sendo cliente", async () => {
    e.antesDoEnvio = () => {
      clienteEscreve();
      mensagens().find((m) => m.id === "msg-real")!.body = "[Teste da Sofia] quero um horário";
    };
    await expect(testar()).rejects.toThrow(ALGUEM_ESCREVEU);
    expect(e.textos).toEqual([]);
    soADoClienteFicou();
  });

  it("no próprio teste, a Sofia lê a fala sem o rótulo", async () => {
    await testar();
    expect(e.lido.join()).toContain("Quero marcar um horário amanhã às 15h");
    expect(e.lido.join()).not.toContain("Teste da Sofia");
  });

  it("o teste pede um serviço ativo do próprio estabelecimento", async () => {
    e.sb!.tabelas.services = [
      { id: "s-0", shop_id: LOJA, name: "Barba", active: false },
      { id: "s-1", shop_id: "outra-loja", name: "Alongamento", active: true },
      { id: "s-2", shop_id: LOJA, name: "Pedicure", active: true },
    ].map((s) => ({ ...s, price: 40, duration_minutes: 45, category: null }));
    await testar();
    expect(e.lido.join()).toContain("Quero marcar Pedicure amanhã às 15h");
  });

  it("serviços não lidos: o teste para antes de criar a conversa", async () => {
    montar({}, { "services.select": { message: "fora do ar" } });
    await expect(testar()).rejects.toThrow("ler os serviços");
    expect(e.sb!.tabelas.whatsapp_conversations).toEqual([]);
  });
});
