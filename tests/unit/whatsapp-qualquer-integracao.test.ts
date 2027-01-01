/**
 * "Qualquer profissional" pelo WhatsApp com o createBooking REAL (booking-core +
 * parser de resposta da RPC). O banco é o mock único (tests/setup/supabase-mock),
 * que aplica os filtros de verdade: lista de profissionais por loja, serviço e
 * profissional ATIVO; histórico durável por loja, tipo de evento, conversa e
 * serviço; reserva conferida pela loja. Há dados de outra loja, outra conversa,
 * outro serviço, reserva cancelada e de outro horário que só aparecem se um
 * desses filtros faltar. Só as RPCs e a guarda do Google são dublês. Prova:
 * - a guarda do Google roda para cada profissional tentado (dentro do createBooking);
 * - slot_taken/blocked chegam como result.error (parser real) e passam ao próximo;
 * - Google ocupado passa ao próximo; check_failed vira falha temporária;
 * - todas as tentativas usam a MESMA chave de idempotência.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { makeSupabaseMock } from "../setup/supabase-mock";

const m = vi.hoisted(() => ({
  respostasRpc: new Map<
    string,
    { ok: boolean; appointment_id: string | null; error: string | null }
  >(),
  guarda: new Map<string, { available: boolean; reason: string }>(),
  reservas: [] as Array<{ profissional: string; chave: unknown }>,
  guardaChamadaPara: [] as string[],
  /**
   * chave -> profissional e "hash" do pedido da reserva gravada (só em sucesso,
   * como a RPC real): a mesma chave com pedido diferente (outro profissional,
   * horário, serviço, telefone...) é idempotency_key_reused
   */
  chaves: new Map<string, { prof: string; hash: string }>(),
  /** profissionais cuja reserva outra entrega grava quando esta recebe a chave já usada */
  historicoAposReuso: [] as string[],
  sinais: [] as AbortSignal[],
  pendurarRpc: false,
  /** instante (performance.now) em que a RPC de reserva pendurada foi chamada */
  rpcPenduradaEm: undefined as number | undefined,
  gravarEPendurar: false,
  /** instante (performance.now) em que a RPC que grava e pendura foi chamada */
  gravouEPendurouEm: undefined as number | undefined,
  pendurarLista: false,
  pendurarFuso: false,
  gravarDepoisDoCorte: false,
  /** a RPC pendura e quem grava é o teste (gravarNaMao), na ordem que ele escolher */
  rpcNaMao: false,
  gravarNaMao: undefined as undefined | (() => void),
  /** a ordem entre a gravação e o corte da tentativa, como aconteceu */
  ordem: [] as string[],
  erroPgNaRpc: false,
  atrasoGravacaoMs: 150,
  rpcIniciadas: 0,
  sinaisDaLista: [] as AbortSignal[],
  sb: null as null | ReturnType<typeof import("../setup/supabase-mock").makeSupabaseMock>,
}));

vi.mock("@/lib/quest/booking-guard.server", () => ({
  assertSlotAvailable: vi.fn(async (profissional: string) => {
    m.guardaChamadaPara.push(profissional);
    return m.guarda.get(profissional) ?? { available: true, reason: "ok" };
  }),
}));

vi.mock("@/integrations/supabase/client.server", () => ({
  get supabaseAdmin() {
    return m.sb;
  },
}));

import {
  executeWhatsAppBooking,
  instanteDoPedido,
  limites,
  relogio,
} from "@/lib/realtime/whatsapp-booking.server";

// o dia do pedido congelado no carregamento: fixture e pedido nunca caem em dias
// diferentes se a suíte cruzar a meia-noite
const DIA_DO_PEDIDO = new Date(Date.now() + 86_400_000).toISOString().slice(0, 10);
const amanha = () => DIA_DO_PEDIDO;
const LOJA = "loja-1";
const FUSO = "America/Sao_Paulo";
/** instante do pedido (amanhã 10:00) no fuso da loja, como o src calcula */
const instante = (hora = "10:00") =>
  instanteDoPedido({ date: amanha(), time: hora }, FUSO).toISOString();

const ativo = { active: true };
type Tabelas = Parameters<typeof makeSupabaseMock>[0];

/** reserva + marcador WHATSAPP_BOOKING_CREATED desta loja, conversa e serviço */
function eventoCriado(tenant: string, agendamento: string, conversa: string, servico: string) {
  return {
    id: `ev-${tenant}-${agendamento}`,
    tenant_id: tenant,
    aggregate_type: "appointment",
    aggregate_id: agendamento,
    event_type: "WHATSAPP_BOOKING_CREATED",
    created_at: "2026-11-30T12:00:00Z",
    payload: { appointment_id: agendamento, conversation_id: conversa, service_id: servico },
  };
}
function agendamento(
  id: string,
  loja: string,
  extra: { status?: string; starts_at?: string; service_id?: string } = {},
) {
  // o instante uma vez só (duas leituras do relógio podiam cair em dias diferentes)
  const inicio = extra.starts_at ?? instante();
  return {
    id,
    shop_id: loja,
    status: extra.status ?? "confirmed",
    starts_at: inicio,
    ends_at: new Date(Date.parse(inicio) + 30 * 60_000).toISOString(),
    professional_id: "prof-a",
    service_id: extra.service_id ?? "serv-1",
  };
}

function tabelas(): Tabelas {
  return {
    shops: [
      { id: LOJA, timezone: FUSO },
      { id: "loja-2", timezone: "Asia/Tokyo" },
    ],
    professional_services: [
      // fora da ordem de propósito (o src ordena); o inativo vem primeiro na ordem e
      // só fica de fora pelo filtro de ativo
      {
        shop_id: LOJA,
        service_id: "serv-1",
        professional_id: "prof-0",
        duration_minutes: null,
        professionals: { active: false },
      },
      {
        shop_id: LOJA,
        service_id: "serv-1",
        professional_id: "prof-c",
        duration_minutes: null,
        professionals: ativo,
      },
      {
        shop_id: LOJA,
        service_id: "serv-1",
        professional_id: "prof-b",
        duration_minutes: null,
        professionals: ativo,
      },
      {
        shop_id: LOJA,
        service_id: "serv-1",
        professional_id: "prof-a",
        duration_minutes: null,
        professionals: ativo,
      },
      // outro serviço e outra loja, entre prof-a e prof-b na ordem
      {
        shop_id: LOJA,
        service_id: "serv-2",
        professional_id: "prof-aa",
        duration_minutes: null,
        professionals: ativo,
      },
      {
        shop_id: "loja-2",
        service_id: "serv-1",
        professional_id: "prof-ab",
        duration_minutes: null,
        professionals: ativo,
      },
    ],
    // reservas ativas no MESMO horário que só valem se um filtro faltar
    appointments: [
      agendamento("ag-cruzada", LOJA),
      agendamento("ag-outra-loja", "loja-2"),
      agendamento("ag-outra-conversa", LOJA),
      agendamento("ag-outro-servico", LOJA, { service_id: "serv-2" }),
      agendamento("ag-pedido", LOJA),
      agendamento("ag-cancelada", LOJA, { status: "canceled" }),
      agendamento("ag-outro-horario", LOJA, { starts_at: instante("11:00") }),
    ],
    domain_events: [
      // evento de OUTRA loja apontando para reserva desta loja
      eventoCriado("loja-2", "ag-cruzada", "conv-1", "serv-1"),
      // evento desta loja apontando para reserva de OUTRA loja
      eventoCriado(LOJA, "ag-outra-loja", "conv-1", "serv-1"),
      eventoCriado(LOJA, "ag-outra-conversa", "conv-2", "serv-1"),
      eventoCriado(LOJA, "ag-outro-servico", "conv-1", "serv-2"),
      // outro tipo de evento (pedido, não reserva criada)
      {
        ...eventoCriado(LOJA, "ag-pedido", "conv-1", "serv-1"),
        event_type: "WHATSAPP_BOOKING_REQUESTED",
      },
      eventoCriado(LOJA, "ag-cancelada", "conv-1", "serv-1"),
      eventoCriado(LOJA, "ag-outro-horario", "conv-1", "serv-1"),
    ],
  };
}

/** a RPC real grava a reserva e o marcador de origem desta conversa na mesma transação */
function gravarReservaDaConversa(prof: string) {
  const t = m.sb!.tabelas;
  const id = `ag-${prof}`;
  if (!t.appointments!.some((a) => a.id === id))
    t.appointments!.push({ ...agendamento(id, LOJA), professional_id: prof });
  t.domain_events!.push({
    ...eventoCriado(LOJA, id, "conv-1", "serv-1"),
    id: `ev-${id}-${t.domain_events!.length}`,
  });
}

/**
 * Leituras penduradas (lista de profissionais, fuso da loja) e o sinal entregue
 * à leitura da lista: o builder do mock único, envolvido sem mudar o resto.
 */
function envolver<B extends object>(builder: B, tabela: string): B {
  const pendura = () =>
    (tabela === "professional_services" && m.pendurarLista) ||
    (tabela === "shops" && m.pendurarFuso);
  const proxy: B = new Proxy(builder, {
    get(alvo, k) {
      if ((k === "then" || k === "maybeSingle") && pendura()) {
        return k === "then"
          ? (ok: (v: unknown) => unknown, falha?: (e: unknown) => unknown) =>
              new Promise(() => {}).then(ok, falha)
          : () => new Promise(() => {});
      }
      const v = Reflect.get(alvo, k, alvo) as unknown;
      if (typeof v !== "function") return v;
      return (...args: unknown[]) => {
        if (k === "abortSignal" && tabela === "professional_services")
          m.sinaisDaLista.push(args[0] as AbortSignal);
        const r = (v as (...a: unknown[]) => unknown).apply(alvo, args);
        return r === alvo ? proxy : r;
      };
    },
  });
  return proxy;
}

function montarBanco() {
  const sb = makeSupabaseMock(tabelas(), {
    gravar: true,
    colunas: {
      shops: ["id", "timezone"],
      professional_services: [
        "shop_id",
        "service_id",
        "professional_id",
        "duration_minutes",
        "professionals",
      ],
      appointments: [
        "id",
        "shop_id",
        "status",
        "starts_at",
        "ends_at",
        "professional_id",
        "service_id",
      ],
      domain_events: [
        "id",
        "tenant_id",
        "aggregate_type",
        "aggregate_id",
        "event_type",
        "source",
        "correlation_id",
        "request_id",
        "idempotency_key",
        "payload",
        "created_at",
      ],
    },
    padroes: { domain_events: { created_at: "2026-12-01T12:00:00Z" } },
    rpc: {
      check_idempotency: (a) => rpcDublê("check_idempotency", a as Record<string, unknown>),
      save_idempotency: (a) => rpcDublê("save_idempotency", a as Record<string, unknown>),
      book_appointment_whatsapp: (a) =>
        rpcDublê("book_appointment_whatsapp", a as Record<string, unknown>),
      book_appointment_guest: (a) =>
        rpcDublê("book_appointment_guest", a as Record<string, unknown>),
    },
  });
  const from = sb.from;
  sb.from = (tabela: string) => envolver(from(tabela), tabela);
  const rpc = sb.rpc;
  sb.rpc = (nome: string, args?: unknown) => {
    const p = rpc(nome, args);
    const original = p.abortSignal;
    return Object.assign(p, {
      abortSignal: (sinal: AbortSignal) => {
        if (nome.startsWith("book_appointment")) m.sinais.push(sinal);
        return original(sinal);
      },
    });
  };
  return sb;
}

/** o pedido como a RPC real o compara (request_hash): tudo menos os ids de rastreio */
function hashDoPedido(args: Record<string, unknown>): string {
  const { _correlation_id: _c, _request_id: _r, ...resto } = args;
  return JSON.stringify(
    Object.keys(resto)
      .sort()
      .map((k) => [k, resto[k]]),
  );
}

async function rpcDublê(nome: string, args: Record<string, unknown>): Promise<unknown> {
  if (nome === "check_idempotency")
    return { data: [{ is_replay: false, response: null }], error: null };
  if (nome === "save_idempotency") return { data: null, error: null };
  if (nome === "book_appointment_whatsapp" || nome === "book_appointment_guest") {
    // validação da RPC real (migração 20261124001450) antes de reservar
    if (nome === "book_appointment_whatsapp" && !String(args._conversation_id ?? "").trim()) {
      return {
        data: [
          { ok: false, appointment_id: null, client_id: null, error: "conversation_id_required" },
        ],
        error: null,
      };
    }
    if (m.pendurarRpc) {
      m.rpcPenduradaEm ??= performance.now();
      return new Promise(() => {});
    }
    if (m.erroPgNaRpc)
      return { data: null, error: { message: "connection terminated unexpectedly" } };
    if (m.gravarDepoisDoCorte) {
      // a RPC só grava e responde DEPOIS do corte de prazo (estado ambíguo)
      const prof = String(args._professional_id);
      m.rpcIniciadas++;
      return new Promise((resolve) =>
        setTimeout(() => {
          m.chaves.set(String(args._idempotency_key), { prof, hash: hashDoPedido(args) });
          gravarReservaDaConversa(prof);
          resolve({
            data: [{ ok: true, appointment_id: `ag-${prof}`, error: null, client_id: "cl-1" }],
            error: null,
          });
        }, m.atrasoGravacaoMs),
      );
    }
    if (m.rpcNaMao) {
      const prof = String(args._professional_id);
      m.rpcIniciadas++;
      m.gravarNaMao = () => {
        gravarReservaDaConversa(prof);
        m.ordem.push("gravou");
      };
      return new Promise(() => {});
    }
    if (m.gravarEPendurar) {
      // a reserva e o marcador foram gravados, mas a resposta não chega a tempo
      m.gravouEPendurouEm ??= performance.now();
      gravarReservaDaConversa(String(args._professional_id));
      return new Promise(() => {});
    }
    const prof = String(args._professional_id);
    m.reservas.push({ profissional: prof, chave: args._idempotency_key });
    if (m.respostasRpc.get(prof)?.error === "idempotency_key_reused") {
      for (const outro of m.historicoAposReuso) gravarReservaDaConversa(outro);
    }
    const r = m.respostasRpc.get(prof) ?? {
      ok: true,
      appointment_id: `ag-${prof}`,
      error: null,
    };
    // regra real: chave gravada só em sucesso; mesma chave com outro
    // profissional -> idempotency_key_reused; mesmo profissional -> resposta gravada
    const chave = String(args._idempotency_key);
    const gravada = m.chaves.get(chave);
    if (gravada && gravada.hash !== hashDoPedido(args)) {
      return {
        data: [
          {
            ok: false,
            appointment_id: null,
            error: "idempotency_key_reused",
            client_id: null,
          },
        ],
        error: null,
      };
    }
    if (gravada) {
      return {
        data: [{ ok: true, appointment_id: `ag-${prof}`, error: null, client_id: "cl-1" }],
        error: null,
      };
    }
    // sucesso: a RPC real grava a reserva e o marcador de origem na mesma transação
    if (r.ok) {
      m.chaves.set(chave, { prof, hash: hashDoPedido(args) });
      gravarReservaDaConversa(prof);
    }
    return { data: [{ ...r, client_id: "cl-1" }], error: null };
  }
  return { data: null, error: null };
}

const pedido = () => ({
  shopId: "loja-1",
  serviceId: "serv-1",
  professionalId: "any" as const,
  date: amanha(),
  time: "10:00",
  guestName: "Cliente",
  guestPhone: "+5511999999999",
  conversationId: "conv-1",
});

/** o relógio do módulo: um teste que troca e pendura (sem chegar ao finally) não o deixa trocado */
const relogioDoModulo = relogio.agora;

describe("WhatsApp 'qualquer profissional' com o createBooking real", () => {
  beforeEach(() => {
    relogio.agora = relogioDoModulo;
    // janela de conferência curta nos testes (produção: 3 s, a cada 0,5 s)
    Object.assign(limites, {
      prazoQualquerMs: 20_000,
      totalMs: 25_000,
      conferenciaMs: 60,
      intervaloConferenciaMs: 10,
    });
    m.respostasRpc.clear();
    m.guarda.clear();
    m.reservas = [];
    m.guardaChamadaPara = [];
    m.chaves.clear();
    m.historicoAposReuso = [];
    m.sinais = [];
    m.pendurarRpc = false;
    m.rpcPenduradaEm = undefined;
    m.gravarEPendurar = false;
    m.gravouEPendurouEm = undefined;
    m.pendurarLista = false;
    m.pendurarFuso = false;
    m.gravarDepoisDoCorte = false;
    m.rpcNaMao = false;
    m.gravarNaMao = undefined;
    m.ordem = [];
    m.erroPgNaRpc = false;
    m.atrasoGravacaoMs = 150;
    m.rpcIniciadas = 0;
    m.sinaisDaLista = [];
    m.sb = montarBanco();
  });

  it("slot_taken e blocked da RPC passam ao próximo; a mesma chave em todas", async () => {
    m.respostasRpc.set("prof-a", { ok: false, appointment_id: null, error: "slot_taken" });
    m.respostasRpc.set("prof-b", { ok: false, appointment_id: null, error: "blocked" });
    const r = await executeWhatsAppBooking(pedido(), 30);
    expect(r).toMatchObject({ ok: true, appointmentId: "ag-prof-c" });
    expect(m.reservas.map((x) => x.profissional)).toEqual(["prof-a", "prof-b", "prof-c"]);
    expect(new Set(m.reservas.map((x) => x.chave)).size).toBe(1);
  });

  it("a guarda do Google roda para cada profissional; Google ocupado passa ao próximo sem chamar a RPC", async () => {
    m.guarda.set("prof-a", { available: false, reason: "google_busy" });
    const r = await executeWhatsAppBooking(pedido(), 30);
    expect(r).toMatchObject({ ok: true, appointmentId: "ag-prof-b" });
    expect(m.guardaChamadaPara).toEqual(["prof-a", "prof-b"]);
    expect(m.reservas.map((x) => x.profissional)).toEqual(["prof-b"]);
  });

  it("agenda sem conferência em todos: falha temporária, nenhuma reserva", async () => {
    for (const p of ["prof-a", "prof-b", "prof-c"])
      m.guarda.set(p, { available: false, reason: "check_failed" });
    const r = await executeWhatsAppBooking(pedido(), 30);
    expect(r).toMatchObject({ ok: false, error: "internal_error" });
    expect(m.reservas).toHaveLength(0);
  });

  it("entrega duplicada: chave já gravada com outro profissional -> reconhece a reserva da conversa", async () => {
    m.respostasRpc.set("prof-a", { ok: false, appointment_id: null, error: "slot_taken" });
    m.respostasRpc.set("prof-b", {
      ok: false,
      appointment_id: null,
      error: "idempotency_key_reused",
    });
    // a outra entrega reserva prof-a no momento em que esta recebe a chave já usada
    m.historicoAposReuso = ["prof-a"];
    const r = await executeWhatsAppBooking(pedido(), 30);
    expect(r).toMatchObject({ ok: true, appointmentId: "ag-prof-a" });
    expect(m.reservas.map((x) => x.profissional)).toEqual(["prof-a", "prof-b"]);
  });

  it("falha em um profissional não grava a chave: o próximo reserva com a mesma chave", async () => {
    m.respostasRpc.set("prof-a", { ok: false, appointment_id: null, error: "slot_taken" });
    const r = await executeWhatsAppBooking(pedido(), 30);
    expect(r).toMatchObject({ ok: true, appointmentId: "ag-prof-b" });
    expect([...m.chaves.values()].map((c) => c.prof)).toEqual(["prof-b"]);
  });

  it("recusa da validação que depende do profissional passa ao próximo", async () => {
    m.respostasRpc.set("prof-a", {
      ok: false,
      appointment_id: null,
      error: "professional_required",
    });
    m.respostasRpc.set("prof-b", {
      ok: false,
      appointment_id: null,
      error: "professional_service_mismatch",
    });
    const r = await executeWhatsAppBooking(pedido(), 30);
    expect(r).toMatchObject({ ok: true, appointmentId: "ag-prof-c" });
  });

  it("fora do expediente da LOJA encerra a busca (vale para todos)", async () => {
    m.respostasRpc.set("prof-a", {
      ok: false,
      appointment_id: null,
      error: "outside_business_hours",
    });
    const r = await executeWhatsAppBooking(pedido(), 30);
    expect(r).toMatchObject({ ok: false });
    expect(m.reservas.map((x) => x.profissional)).toEqual(["prof-a"]);
  });

  it("Google ocupado detectado pela própria RPC passa ao próximo", async () => {
    m.respostasRpc.set("prof-a", {
      ok: false,
      appointment_id: null,
      error: "professional_busy_google_calendar",
    });
    const r = await executeWhatsAppBooking(pedido(), 30);
    expect(r).toMatchObject({ ok: true, appointmentId: "ag-prof-b" });
    expect(m.reservas.map((x) => x.profissional)).toEqual(["prof-a", "prof-b"]);
  });

  it("check_failed num profissional e depois recusa da LOJA (fora do expediente): a recusa da loja prevalece", async () => {
    // outside_business_hours vem de business_hours da LOJA (dz23_validate_public_booking):
    // vale também para o profissional que não deu para conferir
    m.guarda.set("prof-a", { available: false, reason: "check_failed" });
    m.respostasRpc.set("prof-b", {
      ok: false,
      appointment_id: null,
      error: "outside_business_hours",
    });
    m.respostasRpc.set("prof-c", {
      ok: false,
      appointment_id: null,
      error: "professional_service_mismatch",
    });
    const r = await executeWhatsAppBooking(pedido(), 30);
    expect(r).toMatchObject({ ok: false, error: "booking_conflict" });
  });

  it("check_failed num profissional e o resto ocupado: falha temporária prevalece", async () => {
    m.guarda.set("prof-a", { available: false, reason: "check_failed" });
    m.guarda.set("prof-b", { available: false, reason: "google_busy" });
    m.guarda.set("prof-c", { available: false, reason: "google_busy" });
    const r = await executeWhatsAppBooking(pedido(), 30);
    expect(r).toMatchObject({ ok: false, error: "internal_error" });
  });

  it("prazo do pedido esgotado com profissionais por tentar: falha temporária", async () => {
    m.respostasRpc.set("prof-a", { ok: false, appointment_id: null, error: "slot_taken" });
    const original = relogio.agora;
    // depois da 1ª tentativa de reserva o relógio salta 25 s: a 2ª já passa dos 20 s
    relogio.agora = () => 1_000_000 + (m.reservas.length >= 1 ? 25_000 : 0);
    try {
      const r = await executeWhatsAppBooking(pedido(), 30);
      expect(r).toMatchObject({ ok: false, error: "internal_error" });
      expect(m.reservas.map((x) => x.profissional)).toEqual(["prof-a"]);
    } finally {
      relogio.agora = original;
    }
  });

  it("RPC pendurada: o prazo corta, aborta o sinal e responde falha temporária", async () => {
    m.pendurarRpc = true;
    const original = limites.prazoQualquerMs;
    const relogioOriginal = relogio.agora;
    limites.prazoQualquerMs = 50;
    // O prazo das tentativas só começa a contar quando a RPC de reserva é chamada:
    // até lá o relógio do pedido fica parado (sob a carga da suíte, os passos
    // anteriores às vezes gastavam os 50 ms e a RPC nem era chamada); dali em
    // diante ele anda junto com o tempo real, e o corte é o timer de verdade.
    relogio.agora = () =>
      m.rpcPenduradaEm === undefined ? 1_000_000 : 1_000_000 + performance.now() - m.rpcPenduradaEm;
    try {
      const inicio = Date.now();
      const r = await executeWhatsAppBooking(pedido(), 30);
      expect(r).toMatchObject({ ok: false, error: "internal_error" });
      expect(Date.now() - inicio).toBeLessThan(2_000);
      // o sinal da tentativa foi entregue à RPC de reserva e abortado no prazo
      expect(m.sinais.length).toBeGreaterThan(0);
      expect(m.sinais.every((s) => s.aborted)).toBe(true);
      // não seguiu tentando os outros profissionais depois do prazo
      expect(m.reservas.length).toBeLessThanOrEqual(1);
    } finally {
      limites.prazoQualquerMs = original;
      relogio.agora = relogioOriginal;
    }
  });

  it("reserva gravada no limite do prazo: confirma pela checagem durável, não pede nova tentativa", async () => {
    m.gravarEPendurar = true;
    const original = limites.prazoQualquerMs;
    const relogioOriginal = relogio.agora;
    // Sob a carga da suíte, com 50 ms os passos anteriores às vezes gastavam o
    // prazo e a RPC nem era chamada (nada gravado, nada a confirmar). Duas
    // proteções: o relógio do pedido fica parado até a RPC que grava e pendura
    // (o tempo dos passos anteriores não sai do prazo das tentativas) e o prazo
    // é de 500 ms, porque cada passo anterior também arma o próprio timer real
    // com o restante. Dali em diante o relógio anda com o tempo real, e o corte
    // da RPC pendurada é o timer de verdade, como antes.
    limites.prazoQualquerMs = 500;
    relogio.agora = () =>
      m.gravouEPendurouEm === undefined
        ? 1_000_000
        : 1_000_000 + performance.now() - m.gravouEPendurouEm;
    try {
      const r = await executeWhatsAppBooking(pedido(), 30);
      // a RPC foi chamada e gravou: a confirmação vem da checagem durável
      expect(m.gravouEPendurouEm).toBeDefined();
      expect(r).toMatchObject({ ok: true, appointmentId: "ag-prof-a" });
    } finally {
      limites.prazoQualquerMs = original;
      relogio.agora = relogioOriginal;
    }
  });

  describe("corrida entre a gravação e o corte da tentativa (relógio falso, ordem fixa)", () => {
    const PRAZO_MS = 100;
    const JANELA_MS = 60;
    const INTERVALO_MS = 10;

    // se um caso estourar o tempo (a promessa do pedido nunca volta), o finally
    // dele não roda: o relógio falso não pode vazar para os casos seguintes (o
    // relógio do pedido, os limites e a RPC na mão o beforeEach de cima repõe)
    afterEach(() => {
      vi.useRealTimers();
    });

    /**
     * Relógio falso (timers e Date) e o relógio do pedido lendo dele: o tempo só
     * anda quando o teste manda, então a ordem entre gravar e cortar é a que o
     * caso escolhe, e não a da carga da máquina.
     */
    async function ateARpc() {
      const antes = Date.now();
      for (let i = 0; i < 500 && !m.gravarNaMao; i++) await vi.advanceTimersByTimeAsync(0);
      expect(m.gravarNaMao, "a RPC de reserva não foi chamada").toBeDefined();
      // os passos antes da RPC não gastaram tempo do relógio falso
      expect(Date.now()).toBe(antes);
      const sinal = m.sinais.at(-1)!;
      expect(sinal.aborted).toBe(false);
      sinal.addEventListener("abort", () => m.ordem.push("corte"), { once: true });
    }

    async function comRelogioFalso(caso: () => Promise<void>) {
      const original = { ...limites };
      const relogioOriginal = relogio.agora;
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
      relogio.agora = () => Date.now();
      Object.assign(limites, {
        prazoQualquerMs: PRAZO_MS,
        conferenciaMs: JANELA_MS,
        intervaloConferenciaMs: INTERVALO_MS,
      });
      m.rpcNaMao = true;
      try {
        await caso();
      } finally {
        vi.useRealTimers();
        relogio.agora = relogioOriginal;
        Object.assign(limites, original);
      }
    }

    it("grava e depois corta: a checagem durável acha a reserva e confirma", async () => {
      await comRelogioFalso(async () => {
        let resposta: unknown;
        const pedidoEmVoo = executeWhatsAppBooking(pedido(), 30).then((r) => (resposta = r));
        await ateARpc();
        m.gravarNaMao!(); // a transação commita no limite...
        await vi.advanceTimersByTimeAsync(PRAZO_MS - 1);
        expect(m.ordem).toEqual(["gravou"]); // ...ainda dentro do prazo
        expect(resposta).toBeUndefined();
        await vi.advanceTimersByTimeAsync(1); // e o corte vem logo depois
        expect(m.ordem).toEqual(["gravou", "corte"]);
        await vi.advanceTimersByTimeAsync(JANELA_MS);
        await pedidoEmVoo;
        expect(resposta).toMatchObject({ ok: true, appointmentId: "ag-prof-a" });
        expect(m.rpcIniciadas).toBe(1);
      });
    });

    it("corta e depois grava: a conferência, ainda na janela, acha a reserva e confirma", async () => {
      await comRelogioFalso(async () => {
        let resposta: unknown;
        const pedidoEmVoo = executeWhatsAppBooking(pedido(), 30).then((r) => (resposta = r));
        await ateARpc();
        await vi.advanceTimersByTimeAsync(PRAZO_MS); // o corte vence a corrida
        expect(m.ordem).toEqual(["corte"]);
        // a conferência já olhou e não achou: espera a próxima volta
        await vi.advanceTimersByTimeAsync(2 * INTERVALO_MS + 5);
        expect(resposta).toBeUndefined();
        m.gravarNaMao!(); // a transação cancelada ainda commita, dentro da janela
        expect(m.ordem).toEqual(["corte", "gravou"]);
        await vi.advanceTimersByTimeAsync(INTERVALO_MS);
        await pedidoEmVoo;
        expect(resposta).toMatchObject({ ok: true, appointmentId: "ag-prof-a" });
        // e não tentou outro profissional depois do corte
        expect(m.rpcIniciadas).toBe(1);
      });
    });

    it("contraprova: corta e só grava depois da janela de conferência, a resposta é falha temporária", async () => {
      await comRelogioFalso(async () => {
        let resposta: unknown;
        const pedidoEmVoo = executeWhatsAppBooking(pedido(), 30).then((r) => (resposta = r));
        await ateARpc();
        await vi.advanceTimersByTimeAsync(PRAZO_MS + JANELA_MS + INTERVALO_MS);
        await pedidoEmVoo;
        expect(resposta).toMatchObject({ ok: false, error: "internal_error" });
        m.gravarNaMao!(); // tarde demais: a resposta já saiu (o reenvio confirma depois)
        expect(m.ordem).toEqual(["corte", "gravou"]);
      });
    });
  });

  it("leitura da lista pendurada: o sinal chega à consulta, é abortado e a resposta é temporária", async () => {
    m.pendurarLista = true;
    const original = limites.prazoQualquerMs;
    // O prazo conta desde a ENTRADA do pedido: com 50 ms, sob a carga da suíte
    // completa, os passos anteriores às vezes gastavam o prazo inteiro e a
    // leitura da lista nem começava (sinaisDaLista vazio). 500 ms dá folga para
    // a leitura começar; ela continua pendurada e só termina pelo corte.
    limites.prazoQualquerMs = 500;
    try {
      const inicio = Date.now();
      const r = await executeWhatsAppBooking(pedido(), 30);
      // quem cortou foi o prazo das tentativas (500 ms), não o corte total
      // (totalMs = 25 s neste arquivo): sem o primeiro, a resposta levaria ~25 s
      expect(Date.now() - inicio).toBeLessThan(10_000);
      expect(r).toMatchObject({ ok: false, error: "internal_error" });
      expect(m.sinaisDaLista.length).toBe(1);
      expect(m.sinaisDaLista[0]!.aborted).toBe(true);
      expect(m.reservas).toHaveLength(0);
    } finally {
      limites.prazoQualquerMs = original;
    }
  });

  it("pré-verificação pendurada (fuso da loja): o corte total responde falha temporária", async () => {
    m.pendurarFuso = true;
    const original = { ...limites };
    limites.totalMs = 80;
    limites.conferenciaMs = 40;
    try {
      const inicio = Date.now();
      const r = await executeWhatsAppBooking(pedido(), 30);
      expect(r).toMatchObject({ ok: false, error: "internal_error" });
      expect(Date.now() - inicio).toBeLessThan(2_000);
      expect(m.reservas).toHaveLength(0);
    } finally {
      Object.assign(limites, original);
    }
  });

  it("RPC grava depois do corte: o reenvio do cliente confirma a MESMA reserva, sem criar outra", async () => {
    m.gravarDepoisDoCorte = true;
    const original = { ...limites };
    limites.prazoQualquerMs = 50;
    limites.totalMs = 80;
    limites.conferenciaMs = 20;
    limites.intervaloConferenciaMs = 5;
    try {
      const primeira = await executeWhatsAppBooking(pedido(), 30);
      expect(primeira).toMatchObject({ ok: false, error: "internal_error" });
      // a gravação tardia acontece
      await new Promise((r) => setTimeout(r, 250));
      m.gravarDepoisDoCorte = false;
      limites.prazoQualquerMs = original.prazoQualquerMs;
      limites.totalMs = original.totalMs;
      const reenvio = await executeWhatsAppBooking(pedido(), 30);
      expect(reenvio).toMatchObject({ ok: true, appointmentId: "ag-prof-a" });
      // nenhuma reserva além da tardia: o reenvio reconheceu, não reservou de novo
      expect(m.reservas.filter((x) => x.profissional !== "prof-a")).toHaveLength(0);
    } finally {
      Object.assign(limites, original);
    }
  });

  it("prazo total contado desde a entrada da rota: orçamento já gasto não reserva", async () => {
    const original = { ...limites };
    limites.conferenciaMs = 30;
    limites.intervaloConferenciaMs = 5;
    const r = await executeWhatsAppBooking(pedido(), 30, {
      inicio: relogio.agora() - limites.totalMs - 1,
    });
    Object.assign(limites, original);
    expect(r).toMatchObject({ ok: false, error: "internal_error" });
    expect(m.reservas).toHaveLength(0);
  });

  it("prazo total já vencido na entrada: não abre janela nova de conferência", async () => {
    const original = { ...limites };
    limites.conferenciaMs = 2_000;
    const inicioTeste = Date.now();
    try {
      const r = await executeWhatsAppBooking(pedido(), 30, {
        inicio: relogio.agora() - limites.totalMs - 1,
      });
      expect(r).toMatchObject({ ok: false, error: "internal_error" });
      expect(Date.now() - inicioTeste).toBeLessThan(500);
    } finally {
      Object.assign(limites, original);
    }
  });

  it("corte TOTAL com a RPC em voo que grava logo depois: a conferência final confirma a reserva", async () => {
    m.gravarDepoisDoCorte = true;
    const original = { ...limites };
    limites.prazoQualquerMs = 10_000;
    m.atrasoGravacaoMs = 400;
    limites.totalMs = 1_200;
    limites.conferenciaMs = 1_000;
    limites.intervaloConferenciaMs = 20;
    try {
      const r = await executeWhatsAppBooking(pedido(), 30);
      expect(m.rpcIniciadas).toBe(1);
      expect(r).toMatchObject({ ok: true, appointmentId: "ag-prof-a" });
    } finally {
      Object.assign(limites, original);
    }
  });

  it("erro do Postgres na RPC (sem linha de resposta): falha temporária, não 'outro horário'", async () => {
    m.erroPgNaRpc = true;
    const r = await executeWhatsAppBooking({ ...pedido(), professionalId: "prof-a" }, 30);
    expect(r).toMatchObject({ ok: false, error: "internal_error" });
  });

  it("erro transitório do Postgres no 'qualquer': falha temporária, não lotação nem conflito", async () => {
    m.erroPgNaRpc = true;
    const r = await executeWhatsAppBooking(pedido(), 30);
    expect(r).toMatchObject({ ok: false, error: "internal_error" });
  });

  it("todos ocupados na RPC: nenhum profissional disponível", async () => {
    for (const p of ["prof-a", "prof-b", "prof-c"]) {
      m.respostasRpc.set(p, { ok: false, appointment_id: null, error: "slot_taken" });
    }
    const r = await executeWhatsAppBooking(pedido(), 30);
    expect(r).toMatchObject({ ok: false, error: "no_professional_available" });
    expect(m.reservas).toHaveLength(3);
  });

  it("reserva desta conversa já gravada e registro de idempotência expirado: confirma pela checagem durável, sem reservar", async () => {
    // a reserva das 10:00 (no fuso da loja) e o marcador desta conversa já
    // existem; o registro da chave expirou (m.chaves vazio)
    gravarReservaDaConversa("prof-b");
    const r = await executeWhatsAppBooking(pedido(), 30);
    expect(r).toMatchObject({ ok: true, appointmentId: "ag-prof-b" });
    expect(m.reservas).toHaveLength(0);
  });

  it("a RPC recebe o pedido inteiro: loja, serviço, horário no fuso da loja, duração, convidado, conversa e a mesma chave", async () => {
    m.respostasRpc.set("prof-a", { ok: false, appointment_id: null, error: "slot_taken" });
    const r = await executeWhatsAppBooking({ ...pedido(), conversationId: "  conv-1  " }, 30);
    expect(r).toMatchObject({ ok: true, appointmentId: "ag-prof-b" });
    const chamadas = m
      .sb!.chamadasRpc.filter((c) => c.nome === "book_appointment_whatsapp")
      .map((c) => c.args as Record<string, unknown>);
    expect(chamadas.map((a) => a._professional_id)).toEqual(["prof-a", "prof-b"]);
    for (const a of chamadas) {
      expect(a).toMatchObject({
        _shop_id: LOJA,
        _service_id: "serv-1",
        _guest_name: "Cliente",
        _guest_phone: "+5511999999999",
        // forma canônica (sem espaços), a mesma que a checagem durável procura
        _conversation_id: "conv-1",
      });
      expect(new Date(String(a._starts_at)).toISOString()).toBe(instante());
      expect(
        new Date(String(a._ends_at)).getTime() - new Date(String(a._starts_at)).getTime(),
      ).toBe(30 * 60_000);
      expect(a._idempotency_key).toBeTruthy();
    }
    expect(new Set(chamadas.map((a) => a._idempotency_key)).size).toBe(1);
  });

  it("conversa com espaços: a checagem durável acha a reserva gravada na forma canônica", async () => {
    gravarReservaDaConversa("prof-c");
    const r = await executeWhatsAppBooking({ ...pedido(), conversationId: " conv-1 " }, 30);
    expect(r).toMatchObject({ ok: true, appointmentId: "ag-prof-c" });
    expect(m.reservas).toHaveLength(0);
  });

  it("mais de uma página de profissionais (50 por leitura): segue pelo cursor, sem repetir nem pular", async () => {
    const extras = Array.from({ length: 55 }, (_, i) => `prof-p${String(i).padStart(2, "0")}`);
    m.sb!.tabelas.professional_services!.push(
      ...extras.map((p) => ({
        shop_id: LOJA,
        service_id: "serv-1",
        professional_id: p,
        duration_minutes: null,
        professionals: ativo,
      })),
    );
    // todos ocupados, menos o último da segunda página
    for (const p of ["prof-a", "prof-b", "prof-c", ...extras.slice(0, -1)])
      m.respostasRpc.set(p, { ok: false, appointment_id: null, error: "slot_taken" });
    const r = await executeWhatsAppBooking(pedido(), 30);
    expect(r).toMatchObject({ ok: true, appointmentId: "ag-prof-p54" });
    const tentados = m.reservas.map((x) => x.profissional);
    expect(tentados).toEqual(["prof-a", "prof-b", "prof-c", ...extras]);
  });
});
