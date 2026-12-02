/**
 * Agendamento pelo WhatsApp: UMA emissão por agendamento, mesmo com o webhook
 * reentregando o pedido (em sequência ou ao mesmo tempo).
 *
 * Roda o fluxo inteiro com o código real (executeWhatsAppBooking +
 * createBooking + parser da RPC) sobre o mock único do
 * Supabase (tests/setup/supabase-mock), que aplica os filtros de verdade. Só
 * são dublês: a guarda da agenda (Google/ao vivo) e as RPCs, escritas como o
 * banco real se comporta (conferido no Supabase local em 2026-12-02):
 * - check_idempotency (chamada dentro do createBooking) lê idempotency_records
 *   (por loja e operação), que só save_idempotency grava — e o createBooking só
 *   a chama em reserva do admin: no WhatsApp ela nunca acha a reserva;
 * - book_appointment_whatsapp, numa transação só: recusa conversa vazia e
 *   convidado inválido; a chave mora em idempotency_keys (chave GLOBAL, escopo
 *   public_booking, request_hash no response_body, validade de 1 dia): mesma
 *   chave e mesmo pedido devolve a reserva gravada SE ela existe nesta loja e
 *   está ativa (e repõe o marcador se faltar); cancelada, com falta ou apagada,
 *   a chave sai e o pedido vira reserva nova (migração 20261124001760); mesma
 *   chave com outro pedido é idempotency_key_reused; profissional sem vínculo
 *   com o serviço na loja é
 *   professional_service_mismatch; horário ocupado é slot_taken; senão grava a
 *   reserva (pending), a chave, o marcador WHATSAPP_BOOKING_CREATED e — como o
 *   trigger trg_appointment_event — as três entradas do outbox (realtime,
 *   google_sync, push), com o índice único de agendamento e canal (20261124001420).
 *
 * Antes da 20261124001760, cancelar e pedir de novo o mesmo horário pela mesma
 * conversa (em até 1 dia) recebia da RPC a reserva CANCELADA e o app respondia
 * "Agendamento confirmado" (com a reserva apagada, "tente de novo" sem fim).
 * A prova no banco real está em tests/sql/whatsapp-reserva-atomica-comportamento.sql.
 *
 * "Emissão" aqui é tudo que vira notificação ou histórico: entradas do outbox,
 * eventos emitidos pelo app (emitEvent) e o marcador de origem.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { makeSupabaseMock } from "../setup/supabase-mock";

type Linha = Record<string, unknown>;
type Resposta = { data: unknown; error: { message: string; code?: string } | null };

const m = vi.hoisted(() => ({
  sb: null as null | ReturnType<typeof import("../setup/supabase-mock").makeSupabaseMock>,
  emitEvent: vi.fn(async () => "evento"),
  /** recusa forçada da RPC por profissional (ex.: slot_taken, check_failed) */
  respostas: new Map<string, string>(),
  /** guarda da agenda: horário ocupado fora do banco (Google), por profissional e instante */
  ocupadoNoGoogle: new Set<string>(),
  erroCheck: false,
  /** tabelas cuja leitura falha (conexão caiu) */
  falharLeitura: new Set<string>(),
  /** chamado a cada reserva enviada à RPC, antes de ela ler a chave */
  aoReservar: null as null | ((profissional: string, args: Record<string, unknown>) => void),
  seq: 0,
}));

vi.mock("@/lib/realtime/event-emitter.server", () => ({ emitEvent: m.emitEvent }));
vi.mock("@/lib/quest/booking-guard.server", () => ({
  assertSlotAvailable: vi.fn(async (profissional: string, inicio: string, fim: string) => {
    if (m.ocupadoNoGoogle.has(`${profissional}@${new Date(inicio).toISOString()}`))
      return { available: false, reason: "google_busy" };
    // conferência ao vivo: reserva ativa do profissional que cruza o horário
    const ocupado = (m.sb?.tabelas.appointments ?? []).some(
      (a) =>
        a.professional_id === profissional &&
        !liberaHorario(String(a.status)) &&
        Date.parse(String(a.starts_at)) < Date.parse(fim) &&
        Date.parse(String(a.ends_at)) > Date.parse(inicio),
    );
    return ocupado ? { available: false, reason: "busy" } : { available: true, reason: "ok" };
  }),
}));
vi.mock("@/integrations/supabase/client.server", () => ({
  get supabaseAdmin() {
    return m.sb;
  },
}));

import { executeWhatsAppBooking, instanteDoPedido } from "@/lib/realtime/whatsapp-booking.server";

const LOJA = "loja-1";
const SP = "America/Sao_Paulo";
// o dia congelado no carregamento: fixture e pedido nunca caem em dias diferentes
const DIA = new Date(Date.now() + 48 * 3600_000).toISOString().slice(0, 10);
const CANAIS = ["realtime", "google_sync", "push"] as const;

function liberaHorario(status: string) {
  return status === "canceled" || status === "no_show";
}

const pedido = (professionalId: string, extra: Partial<Record<string, unknown>> = {}) => ({
  shopId: LOJA,
  serviceId: "serv-1",
  professionalId,
  date: DIA,
  time: "10:00",
  guestName: "Cliente",
  guestPhone: "+5511999999999",
  conversationId: "conv-1",
  ...extra,
});
type Pedido = ReturnType<typeof pedido>;

/** a mesma chave do src (conversa, data, hora, serviço e profissional pedidos) */
const chaveDe = (p: Pedido) =>
  ["wa", p.conversationId, p.date, p.time, p.serviceId, p.professionalId]
    .map((parte) => encodeURIComponent(String(parte)))
    .join("|");

const vinculo = (professional_id: string, extra: Linha = {}) => ({
  shop_id: LOJA,
  service_id: "serv-1",
  professional_id,
  professionals: { active: true },
  ...extra,
});

function tabelas(): Record<string, Linha[]> {
  return {
    shops: [
      { id: LOJA, timezone: SP },
      { id: "loja-2", timezone: "Asia/Tokyo" },
    ],
    professional_services: [
      // armadilhas na frente da ordem: inativo, outra loja, outro serviço
      vinculo("prof-0", { professionals: { active: false } }),
      vinculo("prof-00", { shop_id: "loja-2" }),
      vinculo("prof-000", { service_id: "serv-2" }),
      // fora de ordem de propósito (o src ordena)
      vinculo("prof-b"),
      vinculo("prof-a"),
    ],
    appointments: [],
    domain_events: [],
    // checagem inicial (check_idempotency): o WhatsApp nunca grava aqui
    idempotency_records: [],
    // chave da RPC de reserva (book_appointment_guest)
    idempotency_keys: [],
    outbox_events: [],
  };
}

/** request_hash da RPC real: loja, profissional, serviço, horário, convidado e notas */
function hashDoPedido(args: Linha): string {
  return JSON.stringify(
    [
      "_shop_id",
      "_professional_id",
      "_service_id",
      "_starts_at",
      "_ends_at",
      "_guest_name",
      "_guest_phone",
      "_guest_email",
      "_notes",
    ].map((k) => args[k] ?? ""),
  );
}
const UM_DIA = 86_400_000;

const linhaRpc = (ok: boolean, id: string | null, error: string | null): Resposta => ({
  data: [{ ok, appointment_id: id, client_id: ok ? "cl-1" : null, error }],
  error: null,
});

/** grava reserva + chave + marcador + outbox do trigger (uma transação) */
function gravarReserva(
  a: { loja: string; prof: string; serv: string; inicio: string; fim: string; conversa: string },
  chave: string | null,
  hash: string,
  extra: { status?: string; comMarcador?: boolean } = {},
): string {
  const t = m.sb!.tabelas;
  const id = `ag-${++m.seq}`;
  t.appointments!.push({
    id,
    shop_id: a.loja,
    professional_id: a.prof,
    service_id: a.serv,
    starts_at: a.inicio,
    ends_at: a.fim,
    // book_appointment_guest grava a reserva como pending
    status: extra.status ?? "pending",
  });
  // trigger trg_appointment_event: uma entrada por canal (índice único)
  for (const canal of CANAIS) {
    if (t.outbox_events!.some((o) => o.aggregate_id === id && o.channel === canal))
      throw new Error(`outbox_agendamento_criado_canal_uidx: ${id}/${canal}`);
    t.outbox_events!.push({
      id: `ob-${id}-${canal}`,
      aggregate_id: id,
      channel: canal,
      event_type: "APPOINTMENT_CREATED",
    });
  }
  if (extra.comMarcador ?? true) {
    t.domain_events!.push({
      id: `ev-${id}`,
      tenant_id: a.loja,
      aggregate_type: "appointment",
      aggregate_id: id,
      event_type: "WHATSAPP_BOOKING_CREATED",
      source: "whatsapp",
      created_at: new Date(Date.now() + m.seq).toISOString(),
      payload: {
        appointment_id: id,
        professional_id: a.prof,
        service_id: a.serv,
        starts_at: a.inicio,
        conversation_id: a.conversa.trim(),
      },
    });
  }
  if (chave)
    gravarChave(chave, { ok: true, appointment_id: id, request_hash: hash, shop_id: a.loja });
  return id;
}

/** linha de idempotency_keys como book_appointment_guest grava (chave global, 1 dia) */
function gravarChave(chave: string, corpo: Linha) {
  m.sb!.tabelas.idempotency_keys!.push({
    key: chave,
    scope: "public_booking",
    response_status: 201,
    response_body: { client_id: "cl-1", error: null, ...corpo },
    created_at: new Date().toISOString(),
    expires_at: new Date(Date.now() + UM_DIA).toISOString(),
  });
}

/** marcador de origem com os dados da reserva gravada (ON CONFLICT DO NOTHING) */
function marcarOrigem(id: string, conversa: string) {
  const t = m.sb!.tabelas;
  if (
    t.domain_events!.some(
      (e) => e.aggregate_id === id && e.event_type === "WHATSAPP_BOOKING_CREATED",
    )
  )
    return;
  const ag = t.appointments!.find((a) => a.id === id)!;
  t.domain_events!.push({
    id: `ev-${id}-reposto`,
    tenant_id: ag.shop_id,
    aggregate_type: "appointment",
    aggregate_id: id,
    event_type: "WHATSAPP_BOOKING_CREATED",
    source: "whatsapp",
    created_at: new Date().toISOString(),
    payload: {
      appointment_id: id,
      professional_id: ag.professional_id,
      service_id: ag.service_id,
      starts_at: ag.starts_at,
      conversation_id: conversa,
    },
  });
}

function bookWhatsApp(args: Linha): Resposta {
  const conversa = String(args._conversation_id ?? "").trim();
  if (!conversa) return linhaRpc(false, null, "conversation_id_required");
  // book_appointment_guest, na ordem da migração 20261124001620: convidado,
  // chave (lock consultivo), validação da loja/serviço/profissional, horário
  if (String(args._guest_name ?? "").length < 2) return linhaRpc(false, null, "guest_name_invalid");
  if (String(args._guest_phone ?? "").length < 8)
    return linhaRpc(false, null, "guest_phone_invalid");
  const prof = String(args._professional_id);
  m.aoReservar?.(prof, args);
  const forcada = m.respostas.get(prof);
  if (forcada) return linhaRpc(false, null, forcada);
  const t = m.sb!.tabelas;
  const chave = String(args._idempotency_key);
  const hash = hashDoPedido(args);
  // a chave é GLOBAL (sem loja) e vale enquanto não expira
  const gravada = t.idempotency_keys!.find(
    (k) => k.key === chave && Date.parse(String(k.expires_at)) > Date.now(),
  );
  if (gravada) {
    const corpo = gravada.response_body as Linha;
    const id = String(corpo.appointment_id);
    // 20261124001760: chave de reserva DESTA loja encerrada ou apagada não
    // segura nada — conferido ANTES do hash ("qualquer" usa a mesma chave para
    // todos os candidatos e o hash leva o profissional resolvido). A chave é
    // global: a de OUTRA loja nunca sai (viva = null -> a regra do hash).
    let viva: boolean | null = null;
    if (gravada.scope === "public_booking" && corpo.ok === true) {
      const ag = t.appointments!.find((a) => a.id === id);
      if (ag) viva = ag.shop_id === args._shop_id ? !liberaHorario(String(ag.status)) : null;
      else if (corpo.shop_id === args._shop_id) viva = false;
      else if (corpo.shop_id === undefined && corpo.request_hash === hash) viva = false;
    }
    if (viva === false) {
      t.idempotency_keys!.splice(t.idempotency_keys!.indexOf(gravada), 1);
    } else {
      if (gravada.scope !== "public_booking" || corpo.request_hash !== hash)
        return linhaRpc(false, null, "idempotency_key_reused");
      // a RPC do WhatsApp repõe o marcador da reserva viva, se faltar
      marcarOrigem(id, conversa);
      return linhaRpc(true, id, null);
    }
  }
  // dz23_validate_public_booking: o profissional ativo tem de atender o
  // serviço NESTA loja (senão professional_service_mismatch)
  const vinculado = t.professional_services!.some(
    (v) =>
      v.shop_id === args._shop_id &&
      v.service_id === args._service_id &&
      v.professional_id === prof &&
      (v.professionals as { active: boolean }).active,
  );
  if (!vinculado) return linhaRpc(false, null, "professional_service_mismatch");
  const [inicio, fim] = [String(args._starts_at), String(args._ends_at)];
  const ocupado = t.appointments!.some(
    (a) =>
      a.professional_id === prof &&
      !liberaHorario(String(a.status)) &&
      Date.parse(String(a.starts_at)) < Date.parse(fim) &&
      Date.parse(String(a.ends_at)) > Date.parse(inicio),
  );
  if (ocupado) return linhaRpc(false, null, "slot_taken");
  const id = gravarReserva(
    { loja: String(args._shop_id), prof, serv: String(args._service_id), inicio, fim, conversa },
    chave,
    hash,
  );
  return linhaRpc(true, id, null);
}

/** check_idempotency real: idempotency_records da loja e da operação, não expirado */
function checkIdempotency(args: Linha): Resposta {
  if (m.erroCheck) return { data: null, error: { message: "conexão caiu" } };
  const k = m.sb!.tabelas.idempotency_records!.find(
    (r) =>
      r.tenant_id === args.p_tenant_id &&
      r.key === args.p_key &&
      r.operation === args.p_operation &&
      Date.parse(String(r.expires_at)) > Date.now(),
  );
  return {
    data: [
      k
        ? { id: "k", response: k.response, status_code: 201, is_replay: true }
        : { id: null, response: null, status_code: null, is_replay: false },
    ],
    error: null,
  };
}

/** resposta com erro para qualquer encadeamento (select/eq/order/limit/range/maybeSingle) */
function consultaComErro(): unknown {
  const erro = Promise.resolve({ data: null, error: { message: "conexão caiu" } });
  const proxy: unknown = new Proxy(
    {},
    {
      get(_alvo, k) {
        if (k === "then") return erro.then.bind(erro);
        if (k === "maybeSingle" || k === "single") return () => erro;
        return () => proxy;
      },
    },
  );
  return proxy;
}

function montarBanco() {
  const sb = makeSupabaseMock(tabelas(), {
    gravar: true,
    colunas: {
      shops: ["id", "timezone"],
      professional_services: ["shop_id", "service_id", "professional_id", "professionals"],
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
    // índice único do marcador (20261124001440; parcial no banco: só o tipo
    // CREATED — aqui global, e os pedidos REQUESTED têm agregado uuid próprio)
    unicas: { domain_events: ["aggregate_id", "event_type"] },
    padroes: { domain_events: { created_at: "2026-12-01T12:00:00Z" } },
    rpc: {
      check_idempotency: (a) => checkIdempotency(a as Linha),
      book_appointment_whatsapp: (a) => bookWhatsApp(a as Linha),
    },
  });
  const from = sb.from;
  sb.from = ((tabela: string) => {
    if (m.falharLeitura.has(tabela)) return consultaComErro();
    return from(tabela);
  }) as typeof sb.from;
  return sb;
}

// ─── leituras do estado ────────────────────────────────────────────────────
const t = () => m.sb!.tabelas;
const reservas = () => t().appointments!;
const marcadores = (id?: string) =>
  t().domain_events!.filter(
    (e) => e.event_type === "WHATSAPP_BOOKING_CREATED" && (!id || e.aggregate_id === id),
  );
const pedidosRegistrados = () =>
  t().domain_events!.filter((e) => e.event_type === "WHATSAPP_BOOKING_REQUESTED");
const outbox = (id?: string) => t().outbox_events!.filter((o) => !id || o.aggregate_id === id);
const reservasEnviadas = () =>
  m.sb!.chamadasRpc.filter((c) => c.nome === "book_appointment_whatsapp");
const profissionaisTentados = () =>
  reservasEnviadas().map((c) => (c.args as Linha)._professional_id);
/** o app nunca escreve no outbox nem emite evento: só o trigger (dublê) grava */
function semEmissaoDoApp() {
  expect(m.emitEvent).not.toHaveBeenCalled();
  expect(m.sb!.chamadas.filter((c) => c.tabela === "outbox_events")).toEqual([]);
  expect(m.sb!.chamadasRpc.map((c) => c.nome)).not.toContain("emit_domain_event");
}
/** cada reserva com exatamente uma entrada por canal e um marcador */
function umaEmissaoPorReserva() {
  for (const r of reservas()) {
    const id = String(r.id);
    expect(
      outbox(id)
        .map((o) => o.channel)
        .sort(),
      id,
    ).toEqual([...CANAIS].sort());
    expect(marcadores(id), id).toHaveLength(1);
  }
  expect(outbox()).toHaveLength(reservas().length * CANAIS.length);
}
/** a chave da RPC expirou (validade de 1 dia) */
const esquecerChaves = () => {
  t().idempotency_keys!.length = 0;
};
const cancelar = (id: string, status = "canceled") => {
  reservas().find((r) => r.id === id)!.status = status;
};

beforeEach(() => {
  m.sb = montarBanco();
  m.emitEvent.mockClear();
  m.respostas.clear();
  m.ocupadoNoGoogle.clear();
  m.erroCheck = false;
  m.falharLeitura.clear();
  m.aoReservar = null;
  m.seq = 0;
});

describe("reentrega do webhook: uma emissão por agendamento", () => {
  it("pedido novo: uma reserva, três notificações do trigger, um marcador, nada emitido pelo app", async () => {
    const r = await executeWhatsAppBooking(pedido("prof-a"), 30);
    expect(r).toMatchObject({ ok: true, appointmentId: "ag-1" });
    expect((r as { message: string }).message).toMatch(/^Agendamento confirmado para .*10:00/);
    expect(reservas()).toHaveLength(1);
    umaEmissaoPorReserva();
    semEmissaoDoApp();
    // o pedido fica no histórico (sem outbox): um registro
    expect(pedidosRegistrados()).toHaveLength(1);
  });

  it("três reentregas em sequência: a mesma reserva, nenhuma notificação nova", async () => {
    const primeira = await executeWhatsAppBooking(pedido("prof-a"), 30);
    const repeticoes = [];
    for (let i = 0; i < 3; i++) repeticoes.push(await executeWhatsAppBooking(pedido("prof-a"), 30));

    expect(primeira).toMatchObject({ ok: true, appointmentId: "ag-1" });
    for (const r of repeticoes) {
      expect(r).toEqual({
        ok: true,
        appointmentId: "ag-1",
        message: "Seu agendamento para esse horário já está registrado.",
      });
    }
    expect(reservas()).toHaveLength(1);
    umaEmissaoPorReserva();
    semEmissaoDoApp();
    // a repetição é reconhecida antes da reserva: nem RPC nem novo registro do pedido
    expect(reservasEnviadas()).toHaveLength(1);
    expect(pedidosRegistrados()).toHaveLength(1);
  });

  it("reentrega de 'qualquer profissional' com o horário já ocupado pela própria reserva", async () => {
    await executeWhatsAppBooking(pedido("any"), 30);
    const r = await executeWhatsAppBooking(pedido("any"), 30);
    expect(r).toMatchObject({ ok: true, appointmentId: "ag-1" });
    expect(reservas()).toHaveLength(1);
    umaEmissaoPorReserva();
  });

  // Entregas "simultâneas" aqui intercalam o FLUXO DO APP (checagens, registro do
  // pedido, reparo), não transações: o dublê da RPC é síncrono, como se o banco
  // serializasse a chave. A corrida entre conexões reais (portão, sobreposição
  // comprovada, uma reserva só) é provada contra o Postgres em
  // tests/sql/whatsapp-reserva-concorrencia.sh.
  it("três entregas simultâneas no app: uma reserva e uma emissão; todas devolvem a mesma reserva", async () => {
    const rs = await Promise.all([1, 2, 3].map(() => executeWhatsAppBooking(pedido("prof-a"), 30)));
    for (const r of rs) expect(r).toMatchObject({ ok: true, appointmentId: "ag-1" });
    expect(reservas()).toHaveLength(1);
    umaEmissaoPorReserva();
    semEmissaoDoApp();
  });

  it("repetição que já tem o marcador não grava outro", async () => {
    await executeWhatsAppBooking(pedido("any"), 30);
    await executeWhatsAppBooking(pedido("any"), 30);
    expect(t().domain_events!).toHaveLength(2); // um pedido + um marcador
  });

  it("outra entrega grava o mesmo pedido entre a checagem desta e a RPC: a mesma reserva, nada novo", async () => {
    m.aoReservar = (prof, args) => {
      if (reservas().length) return;
      // a outra entrega, completa (reserva, chave, marcador, outbox), sem marcador
      const id = gravarReserva(
        {
          loja: String(args._shop_id),
          prof,
          serv: String(args._service_id),
          inicio: String(args._starts_at),
          fim: String(args._ends_at),
          conversa: String(args._conversation_id),
        },
        String(args._idempotency_key),
        hashDoPedido(args),
        { comMarcador: false },
      );
      expect(id).toBe("ag-1");
    };
    const r = await executeWhatsAppBooking(pedido("prof-a"), 30);
    expect(r).toMatchObject({ ok: true, appointmentId: "ag-1" });
    expect(reservas()).toHaveLength(1);
    // a RPC desta entrega repôs o marcador da outra
    umaEmissaoPorReserva();
    semEmissaoDoApp();
  });

  it("reentrega atrasada de um pedido cuja data já passou ainda é a mesma reserva", async () => {
    const ontem = new Date(Date.now() - 48 * 3600_000).toISOString().slice(0, 10);
    const p = pedido("prof-a", { date: ontem });
    const inicio = instanteDoPedido(p, SP).toISOString();
    // a reserva daquele pedido (já atendida) e o marcador dela; a chave já expirou
    t().appointments!.push({
      id: "ag-passado",
      shop_id: LOJA,
      professional_id: "prof-a",
      service_id: "serv-1",
      starts_at: inicio,
      ends_at: new Date(Date.parse(inicio) + 30 * 60_000).toISOString(),
      status: "completed",
    });
    t().domain_events!.push({
      id: "ev-ag-passado",
      tenant_id: LOJA,
      aggregate_type: "appointment",
      aggregate_id: "ag-passado",
      event_type: "WHATSAPP_BOOKING_CREATED",
      created_at: "2026-11-30T12:00:00Z",
      payload: { conversation_id: "conv-1", service_id: "serv-1" },
    });

    const r = await executeWhatsAppBooking(p, 30);

    expect(r).toMatchObject({ ok: true, appointmentId: "ag-passado" });
    expect(reservasEnviadas()).toHaveLength(0);
    expect(outbox()).toHaveLength(0);
    expect(marcadores("ag-passado")).toHaveLength(1);
  });

  it.each([
    ["prof-a", "booking_conflict"],
    ["any", "internal_error"],
  ])(
    "mesma chave com OUTRO pedido gravada por outra entrega (%s): recusa fechada, nada novo",
    async (profissional, erro) => {
      // outra entrega grava a mesma chave com outro pedido (hash diferente) e a
      // reserva VIVA dela entre a checagem desta e a RPC: idempotency_key_reused
      m.aoReservar = () => {
        if (t().idempotency_keys!.length) return;
        t().appointments!.push({
          id: "ag-de-outro-pedido",
          shop_id: LOJA,
          professional_id: "prof-z",
          service_id: "serv-1",
          starts_at: "2026-12-31T12:00:00.000Z",
          ends_at: "2026-12-31T12:30:00.000Z",
          status: "pending",
        });
        gravarChave(chaveDe(pedido(profissional)), {
          ok: true,
          appointment_id: "ag-de-outro-pedido",
          request_hash: "outro-pedido",
        });
      };
      const r = await executeWhatsAppBooking(pedido(profissional), 30);
      expect(r).toMatchObject({ ok: false, error: erro });
      expect(JSON.stringify(r)).not.toMatch(/idempotency_key_reused|book_failed/);
      // nada novo: só a reserva da outra entrega
      expect(reservas().map((a) => a.id)).toEqual(["ag-de-outro-pedido"]);
      expect(outbox()).toHaveLength(0);
      expect(marcadores()).toHaveLength(0);
    },
  );

  // idempotency_records (check_idempotency) é o registro de OUTROS fluxos
  // (save_idempotency, reservas do admin): o WhatsApp não o consulta, e uma
  // chave igual lá nunca confirma a reserva de outro pedido
  it.each(["confirmed", "canceled"])(
    "registro genérico com a mesma chave (reserva %s de outro pedido) é ignorado: a reserva segue pela RPC",
    async (status) => {
      const inicio = instanteDoPedido(pedido("prof-a"), SP).toISOString();
      t().appointments!.push({
        id: "ag-de-outro-fluxo",
        shop_id: LOJA,
        professional_id: "prof-z",
        service_id: "serv-1",
        starts_at: inicio,
        ends_at: new Date(Date.parse(inicio) + 30 * 60_000).toISOString(),
        status,
      });
      t().idempotency_records!.push({
        tenant_id: LOJA,
        key: chaveDe(pedido("prof-a")),
        operation: "booking",
        response: { appointment_id: "ag-de-outro-fluxo" },
        expires_at: new Date(Date.now() + UM_DIA).toISOString(),
      });
      const r = await executeWhatsAppBooking(pedido("prof-a"), 30);
      expect(r).toMatchObject({ ok: true, appointmentId: "ag-1" });
      expect((r as { message: string }).message).toMatch(/^Agendamento confirmado/);
      expect(m.sb!.chamadasRpc.map((c) => c.nome)).not.toContain("check_idempotency");
      expect(reservas().find((a) => a.id === "ag-1")).toMatchObject({ professional_id: "prof-a" });
    },
  );

  it("o WhatsApp não consulta o registro genérico (uma falha nele não afeta a reserva)", async () => {
    m.erroCheck = true;
    const r = await executeWhatsAppBooking(pedido("prof-a"), 30);
    expect(r).toMatchObject({ ok: true, appointmentId: "ag-1" });
    umaEmissaoPorReserva();
  });
});

/** a chave do pedido aponta para a reserva (uma linha só) */
function chaveApontaPara(p: Pedido, id: string) {
  const linhas = t().idempotency_keys!.filter((k) => k.key === chaveDe(p));
  expect(linhas.map((k) => (k.response_body as Linha).appointment_id)).toEqual([id]);
}

describe("o mesmo horário de novo depois de cancelar (20261124001760)", () => {
  it.each(["canceled", "no_show"])(
    "reserva %s: o mesmo pedido vira reserva NOVA ativa, com a chave apontando para ela",
    async (status) => {
      await executeWhatsAppBooking(pedido("prof-a"), 30);
      cancelar("ag-1", status);

      const r = await executeWhatsAppBooking(pedido("prof-a"), 30);

      expect(r).toMatchObject({ ok: true, appointmentId: "ag-2" });
      expect((r as { message: string }).message).toMatch(/^Agendamento confirmado/);
      expect(reservas().map((a) => [a.id, a.status])).toEqual([
        ["ag-1", status],
        ["ag-2", "pending"],
      ]);
      chaveApontaPara(pedido("prof-a"), "ag-2");
      umaEmissaoPorReserva();
      semEmissaoDoApp();
    },
  );

  it("'qualquer profissional' cancelado: o mesmo pedido reserva de novo", async () => {
    await executeWhatsAppBooking(pedido("any"), 30);
    cancelar("ag-1");
    const r = await executeWhatsAppBooking(pedido("any"), 30);
    expect(r).toMatchObject({ ok: true, appointmentId: "ag-2" });
    expect(reservas()[1]).toMatchObject({ professional_id: "prof-a", status: "pending" });
    umaEmissaoPorReserva();
  });

  it("'qualquer profissional' cancelado: a recompra cai noutro profissional e reserva (não é reused)", async () => {
    // na 1ª vez prof-a está ocupado no Google: a reserva vai para prof-b
    const prefA = `prof-a@${instanteDoPedido(pedido("any"), SP).toISOString()}`;
    m.ocupadoNoGoogle.add(prefA);
    await executeWhatsAppBooking(pedido("any"), 30);
    expect(reservas()[0]).toMatchObject({ id: "ag-1", professional_id: "prof-b" });
    cancelar("ag-1");
    // prof-a liberou: a recompra tenta prof-a primeiro, com a MESMA chave e outro hash
    m.ocupadoNoGoogle.delete(prefA);

    const r = await executeWhatsAppBooking(pedido("any"), 30);

    expect(r).toMatchObject({ ok: true, appointmentId: "ag-2" });
    expect(reservas()[1]).toMatchObject({ professional_id: "prof-a", status: "pending" });
    chaveApontaPara(pedido("any"), "ag-2");
    umaEmissaoPorReserva();
  });

  it("repetir depois da reserva nova devolve a nova, sem nova emissão", async () => {
    await executeWhatsAppBooking(pedido("prof-a"), 30);
    cancelar("ag-1");
    await executeWhatsAppBooking(pedido("prof-a"), 30);
    const r = await executeWhatsAppBooking(pedido("prof-a"), 30);
    expect(r).toEqual({
      ok: true,
      appointmentId: "ag-2",
      message: "Seu agendamento para esse horário já está registrado.",
    });
    expect(reservas()).toHaveLength(2);
    umaEmissaoPorReserva();
  });

  it("reserva apagada: o mesmo pedido vira reserva nova (sem erro nem 'tente de novo')", async () => {
    await executeWhatsAppBooking(pedido("prof-a"), 30);
    reservas().splice(0, 1);
    const r = await executeWhatsAppBooking(pedido("prof-a"), 30);
    expect(r).toMatchObject({ ok: true, appointmentId: "ag-2" });
    chaveApontaPara(pedido("prof-a"), "ag-2");
  });

  it.each(["pending", "completed", "estado-novo"])(
    "reserva %s no mesmo horário é a mesma reserva (repetição, sem reservar de novo)",
    async (status) => {
      await executeWhatsAppBooking(pedido("prof-a"), 30);
      cancelar("ag-1", status);
      const r = await executeWhatsAppBooking(pedido("prof-a"), 30);
      expect(r).toMatchObject({ ok: true, appointmentId: "ag-1" });
      expect(reservas()).toHaveLength(1);
      expect(reservasEnviadas()).toHaveLength(1);
    },
  );

  it("cancelar e pedir de novo várias vezes: cada vez uma reserva nova, uma emissão cada", async () => {
    for (let i = 1; i <= 25; i++) {
      const r = await executeWhatsAppBooking(pedido("prof-a"), 30);
      expect(r).toMatchObject({ ok: true, appointmentId: `ag-${i}` });
      cancelar(`ag-${i}`);
    }
    expect(reservas()).toHaveLength(25);
    umaEmissaoPorReserva();
  });

  it("depois de reservar de novo, com a chave expirada, a reserva nova é reconhecida pelo histórico", async () => {
    await executeWhatsAppBooking(pedido("any"), 30);
    cancelar("ag-1");
    await executeWhatsAppBooking(pedido("any"), 30);
    esquecerChaves();

    const r = await executeWhatsAppBooking(pedido("any"), 30);

    expect(r).toMatchObject({ ok: true, appointmentId: "ag-2" });
    expect(reservasEnviadas()).toHaveLength(2);
    umaEmissaoPorReserva();
  });

  it("horário tomado por outra pessoa depois do cancelamento: conflito, nada confirmado", async () => {
    await executeWhatsAppBooking(pedido("prof-a"), 30);
    cancelar("ag-1");
    await executeWhatsAppBooking(pedido("prof-a", { conversationId: "conv-9" }), 30);
    const r = await executeWhatsAppBooking(pedido("prof-a"), 30);
    expect(r).toMatchObject({ ok: false, error: "booking_conflict" });
    expect(reservas().map((a) => a.id)).toEqual(["ag-1", "ag-2"]);
  });
});

describe("repetição depois das 24 h (registro de idempotência expirado): histórico durável", () => {
  it("reconhece a reserva da conversa e confirma de novo, sem nova reserva nem emissão", async () => {
    await executeWhatsAppBooking(pedido("any"), 30);
    esquecerChaves();
    const r = await executeWhatsAppBooking(pedido("any"), 30);
    expect(r).toMatchObject({ ok: true, appointmentId: "ag-1" });
    expect(reservasEnviadas()).toHaveLength(1);
    umaEmissaoPorReserva();
  });

  it("mesmo horário com o MESMO profissional é repetição", async () => {
    await executeWhatsAppBooking(pedido("prof-a"), 30);
    esquecerChaves();
    const r = await executeWhatsAppBooking(pedido("prof-a"), 30);
    expect(r).toMatchObject({ ok: true, appointmentId: "ag-1" });
    expect(reservasEnviadas()).toHaveLength(1);
  });

  it("mesmo horário com OUTRO profissional não é repetição", async () => {
    await executeWhatsAppBooking(pedido("prof-a"), 30);
    esquecerChaves();
    const r = await executeWhatsAppBooking(pedido("prof-b"), 30);
    expect(r).toMatchObject({ ok: true, appointmentId: "ag-2" });
    umaEmissaoPorReserva();
  });

  it("reserva do mesmo horário de OUTRA conversa não é repetição desta", async () => {
    await executeWhatsAppBooking(pedido("prof-b", { conversationId: "conv-2" }), 30);
    esquecerChaves();
    const r = await executeWhatsAppBooking(pedido("any"), 30);
    expect(r).toMatchObject({ ok: true, appointmentId: "ag-2" });
    expect(reservas().map((a) => a.professional_id)).toEqual(["prof-b", "prof-a"]);
  });

  it("histórico desta conversa em OUTRO horário não é repetição", async () => {
    await executeWhatsAppBooking(pedido("prof-a", { time: "11:00" }), 30);
    esquecerChaves();
    const r = await executeWhatsAppBooking(pedido("prof-a"), 30);
    expect(r).toMatchObject({ ok: true, appointmentId: "ag-2" });
  });

  it("outro serviço no MESMO horário e conversa não é repetição (a chave inclui o serviço)", async () => {
    await executeWhatsAppBooking(pedido("any"), 30);
    // serv-2 só tem prof-000 nesta loja
    const r = await executeWhatsAppBooking(pedido("any", { serviceId: "serv-2" }), 30);
    expect(r).toMatchObject({ ok: true, appointmentId: "ag-2" });
    expect((reservasEnviadas().at(-1)!.args as Linha)._idempotency_key).toBe(
      chaveDe(pedido("any", { serviceId: "serv-2" })),
    );
    expect(reservas().map((a) => [a.service_id, a.professional_id])).toEqual([
      ["serv-1", "prof-a"],
      ["serv-2", "prof-000"],
    ]);
  });

  it("outro serviço no MESMO horário, sem a chave: o histórico durável também separa o serviço", async () => {
    await executeWhatsAppBooking(pedido("any"), 30);
    esquecerChaves();
    const r = await executeWhatsAppBooking(pedido("any", { serviceId: "serv-2" }), 30);
    expect(r).toMatchObject({ ok: true, appointmentId: "ag-2" });
    expect(reservas()).toHaveLength(2);
  });

  it("histórico de OUTRA loja ou que aponta para reserva de outra loja não é repetição", async () => {
    const inicio = instanteDoPedido(pedido("any"), SP).toISOString();
    const fim = new Date(Date.parse(inicio) + 30 * 60_000).toISOString();
    const reserva = (id: string, loja: string, prof: string) => ({
      id,
      shop_id: loja,
      professional_id: prof,
      service_id: "serv-1",
      starts_at: inicio,
      ends_at: fim,
      status: "confirmed",
    });
    const marcador = (id: string, tenant: string) => ({
      id: `ev-${id}`,
      tenant_id: tenant,
      aggregate_type: "appointment",
      aggregate_id: id,
      event_type: "WHATSAPP_BOOKING_CREATED",
      created_at: new Date(Date.now() + 86_400_000).toISOString(),
      payload: { conversation_id: "conv-1", service_id: "serv-1" },
    });
    // reserva DESTA loja, mesmo horário e conversa, mas com o marcador de outra loja
    t().appointments!.push(reserva("ag-cruzada", LOJA, "prof-a"));
    t().domain_events!.push(marcador("ag-cruzada", "loja-2"));
    // marcador desta loja apontando para reserva de OUTRA loja
    t().appointments!.push(reserva("ag-outra-loja", "loja-2", "prof-z"));
    t().domain_events!.push(marcador("ag-outra-loja", LOJA));

    const r = await executeWhatsAppBooking(pedido("any"), 30);

    // prof-a está ocupado pela reserva cruzada: a nova vai para prof-b
    expect(r).toMatchObject({ ok: true, appointmentId: "ag-1" });
    expect(reservas().find((a) => a.id === "ag-1")).toMatchObject({
      shop_id: LOJA,
      professional_id: "prof-b",
    });
  });

  it("histórico longo: a reserva na 150ª posição ainda é achada (paginação até o fim)", async () => {
    await executeWhatsAppBooking(pedido("any"), 30);
    esquecerChaves();
    // 149 marcadores mais recentes desta conversa e serviço, de reservas antigas
    for (let i = 0; i < 149; i++) {
      t().domain_events!.push({
        id: `ev-antiga-${i}`,
        tenant_id: LOJA,
        aggregate_type: "appointment",
        aggregate_id: `antiga-${i}`,
        event_type: "WHATSAPP_BOOKING_CREATED",
        created_at: new Date(Date.now() + 86_400_000 + i * 1000).toISOString(),
        payload: { conversation_id: "conv-1", service_id: "serv-1" },
      });
    }
    const r = await executeWhatsAppBooking(pedido("any"), 30);
    expect(r).toMatchObject({ ok: true, appointmentId: "ag-1" });
    expect(reservasEnviadas()).toHaveLength(1);
  });

  it("pedido das 13:00 não casa com a reserva das 10:00 de São Paulo (mesmo 13:00Z)", async () => {
    await executeWhatsAppBooking(pedido("prof-a"), 30);
    esquecerChaves();
    const r = await executeWhatsAppBooking(pedido("prof-a", { time: "13:00" }), 30);
    expect(r).toMatchObject({ ok: true, appointmentId: "ag-2" });
  });

  it("conversa com espaços: a mesma forma canônica na chave, no marcador e na checagem durável", async () => {
    await executeWhatsAppBooking(pedido("prof-a", { conversationId: "  conv-1 \n" }), 30);
    const args = reservasEnviadas()[0]!.args as Linha;
    expect(args._conversation_id).toBe("conv-1");
    expect(String(args._idempotency_key).startsWith("wa|conv-1|")).toBe(true);
    expect(marcadores("ag-1")[0]!.payload).toMatchObject({ conversation_id: "conv-1" });
    esquecerChaves();
    const r = await executeWhatsAppBooking(pedido("prof-a", { conversationId: "conv-1  " }), 30);
    expect(r).toMatchObject({ ok: true, appointmentId: "ag-1" });
    expect(reservasEnviadas()).toHaveLength(1);
  });
});

describe("'qualquer profissional'", () => {
  it("tenta só os ativos desta loja e serviço, em ordem, e para no primeiro que reservar", async () => {
    const r = await executeWhatsAppBooking(pedido("any"), 30);
    expect(r).toMatchObject({ ok: true, appointmentId: "ag-1" });
    expect(profissionaisTentados()).toEqual(["prof-a"]);
  });

  it("ocupado (slot_taken), bloqueio da agenda e Google ocupado passam ao próximo", async () => {
    t().professional_services!.push(vinculo("prof-c"), vinculo("prof-d"));
    m.respostas.set("prof-a", "slot_taken");
    m.respostas.set("prof-b", "blocked");
    m.ocupadoNoGoogle.add(`prof-c@${instanteDoPedido(pedido("any"), SP).toISOString()}`);
    const r = await executeWhatsAppBooking(pedido("any"), 30);
    expect(r).toMatchObject({ ok: true, appointmentId: "ag-1" });
    expect(reservas()[0]!.professional_id).toBe("prof-d");
    // a guarda do Google recusa antes da RPC; a mesma chave nas tentativas
    expect(profissionaisTentados()).toEqual(["prof-a", "prof-b", "prof-d"]);
    expect(new Set(reservasEnviadas().map((c) => (c.args as Linha)._idempotency_key)).size).toBe(1);
  });

  it("todos ocupados: nenhum disponível, sem tentar além da lista", async () => {
    m.respostas.set("prof-a", "slot_taken");
    m.ocupadoNoGoogle.add(`prof-b@${instanteDoPedido(pedido("any"), SP).toISOString()}`);
    const r = await executeWhatsAppBooking(pedido("any"), 30);
    expect(r).toMatchObject({ ok: false, error: "no_professional_available" });
    expect(profissionaisTentados()).toEqual(["prof-a"]);
    expect(reservas()).toHaveLength(0);
    expect(outbox()).toHaveLength(0);
  });

  it("agenda sem conferência (check_failed) é falha temporária, não lotação", async () => {
    t().professional_services = [vinculo("prof-a")];
    m.respostas.set("prof-a", "check_failed");
    const r = await executeWhatsAppBooking(pedido("any"), 30);
    expect(r).toMatchObject({ ok: false, error: "internal_error" });
    expect(JSON.stringify(r)).not.toMatch(/book_failed|check_failed/);
  });

  it("loja real com 15 profissionais: o 11º livre reserva", async () => {
    t().professional_services = Array.from({ length: 15 }, (_, i) =>
      vinculo(`prof-${String(i).padStart(2, "0")}`),
    );
    for (let i = 0; i < 10; i++)
      m.respostas.set(`prof-${String(i).padStart(2, "0")}`, "slot_taken");
    const r = await executeWhatsAppBooking(pedido("any"), 30);
    expect(r).toMatchObject({ ok: true, appointmentId: "ag-1" });
    expect(reservasEnviadas()).toHaveLength(11);
    expect(reservas()[0]!.professional_id).toBe("prof-10");
  });

  it("lista em páginas: o 51º (2ª página) livre reserva", async () => {
    t().professional_services = Array.from({ length: 51 }, (_, i) =>
      vinculo(`prof-${String(i).padStart(2, "0")}`),
    );
    for (let i = 0; i < 50; i++)
      m.respostas.set(`prof-${String(i).padStart(2, "0")}`, "slot_taken");
    const r = await executeWhatsAppBooking(pedido("any"), 30);
    expect(r).toMatchObject({ ok: true, appointmentId: "ag-1" });
    expect(reservasEnviadas()).toHaveLength(51);
    expect(reservas()[0]!.professional_id).toBe("prof-50");
  });

  it("lista muda entre páginas e ninguém é pulado (cursor, não deslocamento)", async () => {
    t().professional_services = Array.from({ length: 51 }, (_, i) =>
      vinculo(`prof-${String(i).padStart(2, "0")}`),
    );
    for (let i = 0; i < 50; i++)
      m.respostas.set(`prof-${String(i).padStart(2, "0")}`, "slot_taken");
    // durante a 1ª página, um profissional já tentado sai da lista
    m.aoReservar = (prof) => {
      if (prof === "prof-00")
        t().professional_services = t().professional_services!.filter(
          (v) => v.professional_id !== "prof-00",
        );
    };
    const r = await executeWhatsAppBooking(pedido("any"), 30);
    expect(r).toMatchObject({ ok: true, appointmentId: "ag-1" });
    expect(reservas()[0]!.professional_id).toBe("prof-50");
    expect(new Set(profissionaisTentados()).size).toBe(51);
  });

  it("erro ao ler os profissionais pede nova tentativa (não diz que ninguém está livre)", async () => {
    m.falharLeitura.add("professional_services");
    const r = await executeWhatsAppBooking(pedido("any"), 30);
    expect(r).toMatchObject({ ok: false, error: "internal_error" });
    expect(reservasEnviadas()).toHaveLength(0);
  });
});

describe("respostas e validação", () => {
  it("outro erro da reserva não vaza o código interno na mensagem ao cliente", async () => {
    m.respostas.set("prof-a", "x");
    const r = await executeWhatsAppBooking(pedido("prof-a"), 30);
    expect(r).toMatchObject({ ok: false, error: "booking_conflict" });
    expect((r as { message: string }).message).not.toMatch(/book_failed|\bx\b/);
  });

  it("profissional de OUTRA loja: o banco recusa (vínculo) e nada é gravado nem emitido", async () => {
    // prof-00 atende serv-1 só na loja-2
    const r = await executeWhatsAppBooking(pedido("prof-00"), 30);
    expect(r).toMatchObject({ ok: false, error: "booking_conflict" });
    expect((r as { message: string }).message).not.toMatch(/mismatch/);
    expect(reservas()).toHaveLength(0);
    expect(outbox()).toHaveLength(0);
    expect(marcadores()).toHaveLength(0);
  });

  it("convidado inválido (nome curto): recusado pelo banco, sem reserva nem emissão", async () => {
    const r = await executeWhatsAppBooking(pedido("prof-a", { guestName: "A" }), 30);
    expect(r).toMatchObject({ ok: false });
    expect(reservas()).toHaveLength(0);
    expect(outbox()).toHaveLength(0);
  });

  it("falha ao conferir a agenda (check_failed): resposta temporária, sem código interno", async () => {
    m.respostas.set("prof-a", "check_failed");
    const r = await executeWhatsAppBooking(pedido("prof-a"), 30);
    expect(r).toMatchObject({ ok: false, error: "internal_error" });
    expect(JSON.stringify(r)).not.toMatch(/book_failed|check_failed/);
  });

  it.each([undefined, null, 42, "", "   "])(
    "conversa malformada (%j) é recusada sem exceção e sem consulta alguma",
    async (conversa) => {
      const r = await executeWhatsAppBooking(
        pedido("prof-a", { conversationId: conversa as unknown as string }),
        30,
      );
      expect(r).toMatchObject({ ok: false, error: "validation_error" });
      expect(m.sb!.chamadas).toEqual([]);
      expect(m.sb!.chamadasRpc).toEqual([]);
    },
  );

  it("registro do pedido usa uuid próprio como agregado (id da conversa no payload)", async () => {
    await executeWhatsAppBooking(pedido("prof-a"), 30);
    const req = pedidosRegistrados()[0]!;
    expect(String(req.aggregate_id)).toMatch(/^[0-9a-f-]{36}$/);
    expect(req).toMatchObject({ tenant_id: LOJA, source: "whatsapp" });
    expect(req.payload).toMatchObject({ conversation_id: "conv-1", service_id: "serv-1" });
  });

  it("a reserva recebe o MESMO instante que a checagem durável compara (instanteDoPedido)", async () => {
    await executeWhatsAppBooking(pedido("prof-a"), 30);
    expect((reservasEnviadas()[0]!.args as Linha)._starts_at).toBe(
      instanteDoPedido(pedido("prof-a"), SP).toISOString(),
    );
  });

  it("loja em Manaus: a reserva, a confirmação e os horários alternativos no fuso da loja", async () => {
    t().shops![0]!.timezone = "America/Manaus";
    const ok = await executeWhatsAppBooking(pedido("prof-a"), 30);
    expect((reservasEnviadas()[0]!.args as Linha)._starts_at).toBe(
      instanteDoPedido(pedido("prof-a"), "America/Manaus").toISOString(),
    );
    expect(
      instanteDoPedido({ date: "2026-12-01", time: "10:00" }, "America/Manaus").toISOString(),
    ).toBe("2026-12-01T14:00:00.000Z");
    expect((ok as { message: string }).message).toMatch(/10:00/);

    // o mesmo horário de novo, com outro profissional ocupado: sugere no fuso da loja
    const em = (h: string) =>
      instanteDoPedido(pedido("prof-b", { time: h }), "America/Manaus").toISOString();
    m.respostas.set("prof-b", "slot_taken");
    m.ocupadoNoGoogle.add(`prof-b@${em("10:30")}`).add(`prof-b@${em("11:00")}`);
    // a guarda deixa passar 10:00 (só a RPC recusa)
    const conflito = await executeWhatsAppBooking(pedido("prof-b"), 30);
    expect(conflito).toMatchObject({ ok: false, error: "booking_conflict" });
    expect((conflito as { message: string }).message).toMatch(/11:30, 12:00, 12:30/);
  });

  it.each([null, "", "Fuso/Inexistente"])(
    "fuso da loja inválido (%s): falha temporária, sem reservar",
    async (fuso) => {
      t().shops![0]!.timezone = fuso;
      const r = await executeWhatsAppBooking(pedido("prof-a"), 30);
      expect(r).toMatchObject({ ok: false, error: "internal_error" });
      expect(reservasEnviadas()).toHaveLength(0);
    },
  );

  it("instanteDoPedido: hora de parede de São Paulo, qualquer que seja o fuso do processo", () => {
    expect(instanteDoPedido({ date: "2026-12-01", time: "10:00" }).toISOString()).toBe(
      "2026-12-01T13:00:00.000Z",
    );
    // perto da meia-noite: 23:30 do dia 1 em São Paulo já é dia 2 em UTC
    expect(instanteDoPedido({ date: "2026-12-01", time: "23:30" }).toISOString()).toBe(
      "2026-12-02T02:30:00.000Z",
    );
    for (const errado of [
      { date: "2026-13-01", time: "10:00" },
      { date: "2026-12-01", time: "25:70" },
      { date: "2026-12-01", time: "10h" },
    ])
      expect(Number.isNaN(instanteDoPedido(errado).getTime())).toBe(true);
  });
});
