/**
 * "Qualquer profissional" pelo WhatsApp com o createBooking REAL (booking-core +
 * parser de resposta da RPC). Só o banco (RPCs e tabelas) e a guarda do Google
 * são dublês. Prova, sem depender de comentário:
 * - a guarda do Google roda para cada profissional tentado (dentro do createBooking);
 * - slot_taken/blocked chegam como result.error (parser real) e passam ao próximo;
 * - Google ocupado passa ao próximo; check_failed vira falha temporária;
 * - todas as tentativas usam a MESMA chave de idempotência.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  respostasRpc: new Map<
    string,
    { ok: boolean; appointment_id: string | null; error: string | null }
  >(),
  guarda: new Map<string, { available: boolean; reason: string }>(),
  reservas: [] as Array<{ profissional: string; chave: unknown }>,
  guardaChamadaPara: [] as string[],
  /** chave -> profissional da reserva gravada (só em sucesso, como a RPC real) */
  chaves: new Map<string, string>(),
  historico: [] as string[],
  historicoAposReuso: [] as string[],
  sinais: [] as AbortSignal[],
  pendurarRpc: false,
  gravarEPendurar: false,
  pendurarLista: false,
  pendurarFuso: false,
  gravarDepoisDoCorte: false,
  erroPgNaRpc: false,
  atrasoGravacaoMs: 150,
  rpcIniciadas: 0,
  sinaisDaLista: [] as AbortSignal[],
}));

vi.mock("@/lib/quest/booking-guard.server", () => ({
  assertSlotAvailable: vi.fn(async (profissional: string) => {
    m.guardaChamadaPara.push(profissional);
    return m.guarda.get(profissional) ?? { available: true, reason: "ok" };
  }),
}));
vi.mock("@/lib/realtime/event-emitter.server", () => ({ emitEvent: vi.fn(async () => "ev") }));

vi.mock("@/integrations/supabase/client.server", () => {
  const consulta = (tabela: string) => {
    const q: Record<string, unknown> = {};
    let depois: string | null = null;
    let limite = 1_000;
    for (const k of ["select", "eq", "in", "order", "range"]) q[k] = () => q;
    q.abortSignal = (sinal: AbortSignal) => {
      if (tabela === "professional_services") m.sinaisDaLista.push(sinal);
      return q;
    };
    q.gt = (_c: string, v: string) => {
      depois = v;
      return q;
    };
    q.limit = (n: number) => {
      limite = n;
      return q;
    };
    q.maybeSingle = async () =>
      tabela === "shops" && m.pendurarFuso
        ? new Promise(() => {})
        : tabela === "shops"
          ? { data: { timezone: "America/Sao_Paulo" }, error: null }
          : { data: null, error: null };
    q.insert = () => {
      const promessa = Promise.resolve({ error: null });
      return Object.assign(promessa, { abortSignal: () => promessa });
    };
    q.then = (ok: (v: unknown) => unknown) =>
      (tabela === "professional_services" && m.pendurarLista
        ? new Promise(() => {})
        : Promise.resolve(
            tabela === "professional_services"
              ? {
                  data: [
                    { professional_id: "prof-a" },
                    { professional_id: "prof-b" },
                    { professional_id: "prof-c" },
                  ]
                    .filter((p) => !depois || p.professional_id > depois)
                    .slice(0, limite),
                  error: null,
                }
              : tabela === "domain_events"
                ? { data: m.historico.map((id) => ({ aggregate_id: id, id })), error: null }
                : tabela === "appointments"
                  ? {
                      data: m.historico.map((id) => ({
                        id,
                        status: "confirmed",
                        starts_at: instanteDoPedido({
                          date: amanha(),
                          time: "10:00",
                        }).toISOString(),
                        professional_id: "prof-a",
                      })),
                      error: null,
                    }
                  : { data: [], error: null },
          )
      ).then(ok);
    return q;
  };
  return {
    supabaseAdmin: {
      from: consulta,
      rpc: (nome: string, args: Record<string, unknown>) => {
        const promessa = rpcDublê(nome, args);
        return Object.assign(promessa, {
          abortSignal: (sinal: AbortSignal) => {
            if (nome.startsWith("book_appointment")) m.sinais.push(sinal);
            return promessa;
          },
        });
      },
    },
  };
  async function rpcDublê(nome: string, args: Record<string, unknown>) {
    if (nome === "check_idempotency")
      return { data: [{ is_replay: false, response: null }], error: null };
    if (nome === "book_appointment_whatsapp" || nome === "book_appointment_guest") {
      if (m.pendurarRpc) return new Promise(() => {});
      if (m.erroPgNaRpc)
        return { data: null, error: { message: "connection terminated unexpectedly" } };
      if (m.gravarDepoisDoCorte) {
        // a RPC só grava e responde DEPOIS do corte de prazo (estado ambíguo)
        const prof = String(args._professional_id);
        m.rpcIniciadas++;
        return new Promise((resolve) =>
          setTimeout(() => {
            m.chaves.set(String(args._idempotency_key), prof);
            m.historico = [`ag-${prof}`];
            resolve({
              data: [{ ok: true, appointment_id: `ag-${prof}`, error: null, client_id: "cl-1" }],
              error: null,
            });
          }, m.atrasoGravacaoMs),
        );
      }
      if (m.gravarEPendurar) {
        // a reserva e o marcador foram gravados, mas a resposta não chega a tempo
        m.historico = [`ag-${String(args._professional_id)}`];
        return new Promise(() => {});
      }
      const prof = String(args._professional_id);
      m.reservas.push({ profissional: prof, chave: args._idempotency_key });
      if (m.respostasRpc.get(prof)?.error === "idempotency_key_reused") {
        m.historico = m.historicoAposReuso;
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
      if (gravada && gravada !== prof) {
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
      if (gravada === prof) {
        return {
          data: [{ ok: true, appointment_id: `ag-${prof}`, error: null, client_id: "cl-1" }],
          error: null,
        };
      }
      if (r.ok) m.chaves.set(chave, prof);
      return { data: [{ ...r, client_id: "cl-1" }], error: null };
    }
    return { data: null, error: null };
  }
});

import {
  executeWhatsAppBooking,
  instanteDoPedido,
  limites,
  relogio,
} from "@/lib/realtime/whatsapp-booking.server";

const amanha = () => new Date(Date.now() + 86_400_000).toISOString().slice(0, 10);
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

describe("WhatsApp 'qualquer profissional' com o createBooking real", () => {
  beforeEach(() => {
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
    m.historico = [];
    m.historicoAposReuso = [];
    m.sinais = [];
    m.pendurarRpc = false;
    m.gravarEPendurar = false;
    m.pendurarLista = false;
    m.pendurarFuso = false;
    m.gravarDepoisDoCorte = false;
    m.erroPgNaRpc = false;
    m.atrasoGravacaoMs = 150;
    m.rpcIniciadas = 0;
    m.sinaisDaLista = [];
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
    m.historicoAposReuso = ["ag-prof-a"];
    const r = await executeWhatsAppBooking(pedido(), 30);
    expect(r).toMatchObject({ ok: true, appointmentId: "ag-prof-a" });
    expect(m.reservas.map((x) => x.profissional)).toEqual(["prof-a", "prof-b"]);
  });

  it("falha em um profissional não grava a chave: o próximo reserva com a mesma chave", async () => {
    m.respostasRpc.set("prof-a", { ok: false, appointment_id: null, error: "slot_taken" });
    const r = await executeWhatsAppBooking(pedido(), 30);
    expect(r).toMatchObject({ ok: true, appointmentId: "ag-prof-b" });
    expect([...m.chaves.values()]).toEqual(["prof-b"]);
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
    limites.prazoQualquerMs = 50;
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
    }
  });

  it("reserva gravada no limite do prazo: confirma pela checagem durável, não pede nova tentativa", async () => {
    m.gravarEPendurar = true;
    const original = limites.prazoQualquerMs;
    limites.prazoQualquerMs = 50;
    try {
      const r = await executeWhatsAppBooking(pedido(), 30);
      expect(r).toMatchObject({ ok: true, appointmentId: "ag-prof-a" });
    } finally {
      limites.prazoQualquerMs = original;
    }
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
});
