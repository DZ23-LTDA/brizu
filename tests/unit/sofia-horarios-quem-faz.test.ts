/**
 * R57 F0: a Sofia (WhatsApp) só oferece horário de quem FAZ o serviço pedido. Equipe de dois: Ana faz
 * o corte, Bruno só a barba e está livre o dia todo. Antes, list_availability sem profissional devolvia
 * os horários de Bruno para o corte, e a gravação recusava (professional_service_mismatch).
 * O "provedor" é um generateText falso que guarda as ferramentas; o teste chama a ferramenta real,
 * que usa o motor real sobre o simulador do banco.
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
/** daqui a 7 dias, no fuso da loja: dentro da janela de 90 dias e todo o expediente no futuro */
const DIA = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Sao_Paulo" }).format(
  new Date(Date.now() + 7 * 24 * 60 * 60_000),
);

function montar(vinculos: Array<{ professional_id: string; service_id: string }>) {
  estado.sb = makeSupabaseMock(
    {
      shops: [
        {
          id: "loja-1",
          name: "Studio X",
          ai_auto_reply_enabled: true,
          timezone: "America/Sao_Paulo",
        },
      ],
      shop_secrets: [],
      whatsapp_conversations: [
        {
          id: "conv-1",
          shop_id: "loja-1",
          phone: TELEFONE,
          contact_name: "Maria",
          ai_paused_until: null,
          status: "open",
          assigned_to: null,
          client_id: null,
          human_requested: false,
        },
      ],
      whatsapp_messages: [
        {
          id: "m-0",
          conversation_id: "conv-1",
          shop_id: "loja-1",
          direction: "inbound",
          body: "quero marcar um corte",
          media_type: null,
          external_id: null,
          created_at: "2026-12-02T10:00:00.000Z",
        },
      ],
      appointments: [],
      services: [
        { id: "corte", shop_id: "loja-1", name: "Corte", duration_minutes: 30, active: true },
        { id: "barba", shop_id: "loja-1", name: "Barba", duration_minutes: 30, active: true },
      ],
      professionals: [
        { id: "ana", shop_id: "loja-1", name: "Ana", active: true },
        { id: "bruno", shop_id: "loja-1", name: "Bruno", active: true },
      ],
      professional_services: vinculos.map((v) => ({ shop_id: "loja-1", ...v })),
      business_hours: [0, 1, 2, 3, 4, 5, 6].map((weekday) => ({
        shop_id: "loja-1",
        weekday,
        opens_at: "09:00",
        closes_at: "12:00",
        break_start: null,
        break_end: null,
        closed: false,
      })),
      barber_schedule_blocks: [],
      appointment_holds: [],
      calendar_busy_blocks: [],
      sofia_audit_log: [],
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

type Horarios = { count: number; slots: Array<{ professional_id: string }> };

async function horarios(pedido: Record<string, unknown>): Promise<Horarios> {
  await sofiaBarberReply("loja-1", "conv-1");
  const tools = estado.pedidos[0]!.tools as Record<string, { execute(a: unknown): unknown }>;
  return (await tools.list_availability!.execute({ date: DIA, ...pedido })) as Horarios;
}

beforeEach(() => {
  estado.pedidos.length = 0;
  estado.enviados.length = 0;
});

describe("Sofia: horários só de quem faz o serviço", () => {
  const vinculos = [
    { professional_id: "ana", service_id: "corte" },
    { professional_id: "bruno", service_id: "barba" },
  ];

  it("corte sem profissional: oferece os horários da Ana e nenhum do Bruno (livre o dia todo)", async () => {
    montar(vinculos);
    const r = await horarios({ service_id: "corte" });
    expect(r.count).toBeGreaterThan(0);
    expect(new Set(r.slots.map((s) => s.professional_id))).toEqual(new Set(["ana"]));
  });

  it("barba sem profissional: só os do Bruno", async () => {
    montar(vinculos);
    const r = await horarios({ service_id: "barba" });
    expect(new Set(r.slots.map((s) => s.professional_id))).toEqual(new Set(["bruno"]));
  });

  it("corte com o Bruno pedido: nenhum horário (a gravação o recusaria)", async () => {
    montar(vinculos);
    const r = await horarios({ service_id: "corte", professional_id: "bruno" });
    expect(r.count).toBe(0);
  });

  it("serviço sem nenhum vínculo: nenhum horário, como no /agendar (lista vazia)", async () => {
    montar([]);
    const r = await horarios({ service_id: "corte" });
    expect(r.count).toBe(0);
  });
});
