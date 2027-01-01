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

function montar(
  vinculos: Array<{ professional_id: string; service_id: string }>,
  fuso = "America/Sao_Paulo",
  /** a leitura das jornadas falha (a tabela não está no simulador) */
  semJornadas = false,
  tabelas: Record<string, Array<Record<string, unknown>>> = {},
) {
  estado.sb = makeSupabaseMock(
    {
      shops: [
        {
          id: "loja-1",
          name: "Studio X",
          ai_auto_reply_enabled: true,
          timezone: fuso,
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
      brizu_horarios_especiais: [],
      ...(semJornadas ? {} : { professional_regular_schedule: [] }),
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
      ...tabelas,
    },
    {
      rpc: {
        rate_limit_check: () => [{ allowed: true, current_count: 1, retry_after: 0 }],
        brizu_numero_bloqueado: () => ({ data: false, error: null }),
        brizu_recurso_liberado: () => ({ data: true, error: null }),
        sofia_reservar_por_mensagem: () => ({
          data: [{ ok: true, situacao: "nova", reserva_id: "ag-9", profissional_id: "ana" }],
          error: null,
        }),
        sofia_log_appointment_action: () => ({ data: null, error: null }),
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

describe("Sofia: a agenda não foi lida", () => {
  const corte = [{ professional_id: "ana", service_id: "corte" }];

  it("a consulta diz que não leu; não devolve zero horários", async () => {
    montar(corte, "America/Sao_Paulo", true);
    const r = await horarios({ service_id: "corte" });
    expect(r).toMatchObject({ ok: false, error: "agenda_nao_lida" });
    expect(r).not.toHaveProperty("count");
    expect(estado.sb!.chamadas.filter((c) => c.tabela === "sofia_audit_log")).toEqual([
      expect.objectContaining({ dados: expect.objectContaining({ status: "error" }) }),
    ]);
  });

  it("o pedido de marcar não diz que o horário está ocupado", async () => {
    montar(corte, "America/Sao_Paulo", true);
    await sofiaBarberReply("loja-1", "conv-1");
    const tools = estado.pedidos[0]!.tools as Record<string, { execute(a: unknown): unknown }>;
    const r = await tools.create_appointment!.execute({
      service_id: "corte",
      starts_at: `${DIA}T09:00:00-03:00`,
    });
    expect(r).toMatchObject({ ok: false, error: "agenda_nao_lida" });
  });
});

describe("Sofia: o horário especial de uma data", () => {
  const texto = async (bloqueio: Record<string, unknown>) => {
    montar([{ professional_id: "ana", service_id: "corte" }], "America/Sao_Paulo", false, {
      brizu_horarios_especiais: [
        {
          shop_id: "loja-1",
          dia: DIA,
          abre: "10:00",
          fecha: "14:00",
          pausa_inicio: null,
          pausa_fim: null,
        },
      ],
      barber_schedule_blocks: [
        {
          shop_id: "loja-1",
          professional_id: null,
          starts_at: `${DIA}T00:00:00-03:00`,
          ends_at: `${DIA}T23:59:00-03:00`,
          ...bloqueio,
        },
      ],
    });
    await sofiaBarberReply("loja-1", "conv-1");
    return (estado.pedidos[0]! as unknown as { system: string }).system;
  };
  const SO_EM = `Só em ${DIA.slice(8)}/${DIA.slice(5, 7)}`;

  it("é dito ao cliente, mesmo com parte do dia bloqueada ou alguém de folga", async () => {
    expect(await texto({ ends_at: `${DIA}T11:00:00-03:00` })).toContain(SO_EM);
    estado.pedidos.length = 0;
    expect(await texto({ professional_id: "ana" })).toContain(SO_EM);
  });

  it("não é dito quando a data foi fechada depois", async () => {
    expect(await texto({})).not.toContain(SO_EM);
  });
});

describe("Sofia: loja de Manaus", () => {
  it("o modelo recebe o relógio da loja e não consegue marcar no fuso de Brasília", async () => {
    montar([{ professional_id: "ana", service_id: "corte" }], "America/Manaus");
    const r = (await horarios({ service_id: "corte" })) as unknown as {
      slots: Array<{ starts_at: string; label: string }>;
    };
    // a loja abre às 09:00 de Manaus: 13:00 em UTC
    expect(new Date(r.slots[0]!.starts_at).toISOString()).toBe(`${DIA}T13:00:00.000Z`);
    expect(r.slots[0]!.label).toMatch(/09:00$/);

    const pedido = estado.pedidos[0]! as { system: string; tools: unknown };
    expect(pedido.system).toContain("Fuso: America/Manaus.");
    expect(pedido.system).not.toContain("America/Sao_Paulo");
    expect(pedido.system).toContain(
      "Ao oferecer, confirmar ou remarcar um horário, escreva (horário de Manaus) depois da hora",
    );

    const tools = pedido.tools as Record<string, { execute(a: unknown): Promise<unknown> }>;
    const errado = {
      service_id: "corte",
      starts_at: `${DIA}T10:00:00-03:00`,
      client_name: "Maria",
    };
    expect(await tools.create_appointment!.execute(errado)).toMatchObject({
      ok: false,
      error: "fuso_da_loja",
    });
    expect(
      await tools.reschedule_appointment!.execute({
        appointment_id: "ag-1",
        new_starts_at: `${DIA}T10:00:00-03:00`,
      }),
    ).toMatchObject({ ok: false, error: "fuso_da_loja" });
  });

  it("o resumo que o cliente confirma sai com a hora e o fuso do estabelecimento", async () => {
    montar([{ professional_id: "ana", service_id: "corte" }], "America/Manaus");
    estado.sb!.tabelas.whatsapp_conversations![0]!.client_id = "ficha-1";
    await horarios({ service_id: "corte" });
    const tools = estado.pedidos[0]!.tools as Record<string, { execute(a: unknown): unknown }>;
    const [ano, mes, dia] = DIA.split("-");
    expect(
      await tools.create_appointment!.execute({
        service_id: "corte",
        starts_at: `${DIA}T13:00:00.000Z`,
        client_name: "Maria",
      }),
    ).toMatchObject({
      proposta: true,
      resumo: expect.stringContaining(
        `Corte com Ana, ${new Intl.DateTimeFormat("pt-BR", { weekday: "long", timeZone: "UTC" }).format(new Date(`${DIA}T12:00:00Z`))}, ${dia}/${mes}/${ano} às 09:00 (horário de Manaus)`,
      ),
    });
  });
});
