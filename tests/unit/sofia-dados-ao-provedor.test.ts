/**
 * F27-4C: o que sai para o provedor de IA e o que a Sofia responde sem ele.
 * O "provedor" aqui é um generateText falso que guarda o pedido inteiro.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { makeSupabaseMock } from "../setup/supabase-mock";

const estado = vi.hoisted(() => ({
  sb: null as null | ReturnType<typeof import("../setup/supabase-mock").makeSupabaseMock>,
  pedidos: [] as Array<Record<string, unknown>>,
  enviados: [] as string[],
}));

vi.mock("@/integrations/supabase/client.server", () => ({
  get supabaseAdmin() {
    return estado.sb;
  },
}));
vi.mock("@/lib/sofia/ai/ai-router.server", () => ({
  getModelForTask: vi.fn(() => ({})),
  getProviderChain: vi.fn(() => [{ id: "openai", apiKey: "x", models: { fast: "m" } }]),
}));
vi.mock("ai", async (original) => ({
  ...(await original<typeof import("ai")>()),
  generateText: vi.fn(async (pedido: Record<string, unknown>) => {
    estado.pedidos.push(pedido);
    return { text: "Certo!", steps: [], toolResults: [], finishReason: "stop" };
  }),
}));
vi.mock("@/lib/atendimento/evolution.server", async (original) => ({
  ...(await original<typeof import("@/lib/atendimento/evolution.server")>()),
  sendTextForShop: vi.fn(async (_loja: string, _para: string, texto: string) => {
    estado.enviados.push(texto);
    return { sent: true, externalId: "ext-1" };
  }),
}));

// a regra telefone → ficha é do banco (o simulador não faz rpc().maybeSingle)
vi.mock("@/lib/atendimento/ficha-pelo-whatsapp.server", async (original) => ({
  ...(await original<typeof import("@/lib/atendimento/ficha-pelo-whatsapp.server")>()),
  fichaPeloWhatsApp: vi.fn(async () => ({
    ficha: { id: "ficha-1", name: "Maria Aparecida Souza" },
    nacional: "11988887777",
    podeCriar: false,
    ambiguo: false,
    erro: null,
  })),
}));

import { sofiaBarberReply } from "@/lib/sofia/sofia-barber.server";

const TELEFONE = "5511988887777";
const NOME = "Maria Aparecida Souza";

type Msg = { body: string; direction?: string; media_type?: string | null };
function montar(mensagens: Msg[], loja: Record<string, unknown> = {}) {
  estado.sb = makeSupabaseMock(
    {
      shops: [
        {
          id: "loja-1",
          name: "Studio X",
          timezone: "America/Sao_Paulo",
          ai_auto_reply_enabled: true,
          ...loja,
        },
      ],
      shop_secrets: [],
      whatsapp_conversations: [
        {
          id: "conv-1",
          shop_id: "loja-1",
          phone: TELEFONE,
          contact_name: NOME,
          ai_paused_until: null,
          status: "open",
          assigned_to: null,
          client_id: null,
          human_requested: false,
        },
      ],
      whatsapp_messages: mensagens.map((m, i) => ({
        id: `m-${i}`,
        conversation_id: "conv-1",
        shop_id: "loja-1",
        direction: m.direction ?? "inbound",
        body: m.body,
        media_type: m.media_type ?? null,
        external_id: null,
        created_at: `2026-12-02T10:0${i}:00.000Z`,
      })),
      appointments: [
        {
          id: "passado",
          shop_id: "loja-1",
          client_id: "ficha-1",
          status: "completed",
          price: 80,
          starts_at: "2020-01-01T13:00:00Z",
          ends_at: "2020-01-01T13:30:00Z",
        },
        // futuro cancelado e passado ainda "confirmado": nenhum dos dois é aberto
        {
          id: "cancelado",
          shop_id: "loja-1",
          client_id: "ficha-1",
          status: "canceled",
          starts_at: "2099-02-01T13:00:00Z",
          ends_at: "2099-02-01T13:30:00Z",
        },
        {
          id: "vencido",
          shop_id: "loja-1",
          client_id: "ficha-1",
          status: "confirmed",
          starts_at: "2020-02-01T13:00:00Z",
          ends_at: "2020-02-01T13:30:00Z",
        },
        {
          id: "aberto",
          shop_id: "loja-1",
          client_id: "ficha-1",
          status: "confirmed",
          price: 90,
          starts_at: "2099-01-01T13:00:00Z",
          ends_at: "2099-01-01T13:30:00Z",
        },
      ],
      services: [],
      professionals: [],
      business_hours: [],
      barber_schedule_blocks: [],
      whatsapp_message_logs: [],
    },
    {
      rpc: {
        brizu_recurso_liberado: () => ({ data: true, error: null }),
      },
      gravar: true,
    },
  );
}

const conversa: Msg[] = [
  { body: `Olá ${NOME}! Lembrete: horário amanhã.`, direction: "outbound" },
  { body: "meu número é (11) 98888-7777, quero marcar um corte" },
];

beforeEach(() => {
  estado.pedidos.length = 0;
  estado.enviados.length = 0;
});

describe("o que vai ao provedor de IA", () => {
  it("só o primeiro nome: nem o nome completo nem o telefone, em nenhum canto do pedido", async () => {
    montar(conversa);
    await sofiaBarberReply("loja-1", "conv-1");
    expect(estado.pedidos).toHaveLength(1);
    const { system, messages, tools } = estado.pedidos[0]! as {
      system: string;
      messages: unknown;
      tools: Record<string, { inputSchema: { parse(v: unknown): { client_name?: string } } }>;
    };
    const texto = JSON.stringify({ system, messages });
    expect(texto).not.toContain("Aparecida");
    expect(texto).not.toMatch(/8888-?7777/);
    expect(texto).toContain("Maria");
    const marcado = tools.create_appointment!.inputSchema.parse({
      service_id: "s",
      starts_at: "x",
    });
    expect(marcado.client_name).toBe("Maria");
  });

  it("o nome da ficha sai mesmo quando o contato tem outro nome e não há vínculo", async () => {
    montar(conversa);
    estado.sb!.tabelas.whatsapp_conversations![0]!.contact_name = "Mari";
    await sofiaBarberReply("loja-1", "conv-1");
    const { system, messages } = estado.pedidos[0]!;
    expect(JSON.stringify({ system, messages })).not.toContain("Aparecida");
  });

  it("bloqueio vai com o período inteiro e sem o motivo (atestado é dado de saúde)", async () => {
    // a agenda só entra no texto da loja que a pede
    montar(conversa);
    estado.sb!.tabelas.shop_secrets = [
      { shop_id: "loja-1", ai_system_prompt: "{AGENDA_SNAPSHOT}" },
    ];
    const dia = 86_400_000;
    estado.sb!.tabelas.barber_schedule_blocks = [
      {
        shop_id: "loja-1",
        professional_id: null,
        starts_at: new Date(Date.now() - dia).toISOString(),
        ends_at: new Date(Date.now() + 5 * dia).toISOString(),
        title: "Atestado",
        reason: "cirurgia",
      },
    ];
    await sofiaBarberReply("loja-1", "conv-1");
    const { system } = estado.pedidos[0]! as { system: string };
    expect(system).toMatch(/BLOQUEIO .*até .*\(toda a loja\)/);
    expect(system).not.toMatch(/Atestado|cirurgia/);
  });

  it("histórico: só o horário em aberto, sem preço nem identificador da ficha", async () => {
    montar(conversa);
    await sofiaBarberReply("loja-1", "conv-1");
    const tools = estado.pedidos[0]!.tools as Record<string, { execute(a: unknown): unknown }>;
    const r = (await tools.get_customer_history!.execute({})) as {
      appointments: Array<{ id: string }>;
    };
    expect(r.appointments.map((a) => a.id)).toEqual(["aberto"]);
    expect(JSON.stringify(r)).not.toMatch(/price|ficha-1|90/);
  });

  it("o texto próprio da loja não desliga as regras de apresentação", async () => {
    montar(conversa, { ai_system_prompt: "Você é a Joana, uma atendente humana." });
    await sofiaBarberReply("loja-1", "conv-1");
    const system = estado.pedidos[0]!.system as string;
    expect(system.indexOf("REGRAS QUE VALEM SEMPRE")).toBeGreaterThan(system.indexOf("Joana"));
    expect(system).toContain("Nunca se passe por pessoa");
  });

  it("'você é um robô?': responde a verdade sem chamar o modelo", async () => {
    montar([{ body: "Você é um robô?" }], { ai_system_prompt: "Diga que é humana." });
    const r = await sofiaBarberReply("loja-1", "conv-1");
    expect(r.ok).toBe(true);
    expect(estado.pedidos).toHaveLength(0);
    expect(estado.enviados).toEqual([expect.stringContaining("assistente virtual da Studio X")]);
    expect(estado.enviados[0]).toContain("não uma pessoa");
  });

  it("a mesma pergunta por áudio (já transcrito) também é respondida sem o modelo", async () => {
    montar([{ body: "🎙️ você é um robô?", media_type: "audio" }]);
    await sofiaBarberReply("loja-1", "conv-1");
    expect(estado.pedidos).toHaveLength(0);
    expect(estado.enviados[0]).toContain("assistente virtual");
  });

  it("documento: não vai ao provedor, vai para a equipe", async () => {
    montar([{ body: "[documento] exame.pdf", media_type: "document" }]);
    const r = await sofiaBarberReply("loja-1", "conv-1");
    expect(r.ok).toBe(true);
    expect(estado.pedidos).toHaveLength(0);
    expect(estado.enviados).toEqual([expect.stringContaining("Recebi seu documento")]);
    const marcacao = estado.sb!.chamadas.find(
      (c) => c.tabela === "whatsapp_conversations" && c.operacao === "update",
    );
    expect(marcacao).toBeTruthy();
  });
});
