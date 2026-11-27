import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  emitEvent: vi.fn(async () => "evento-1"),
  createBooking: vi.fn(),
  repeticaoDaReserva: vi.fn(
    async (_loja: string, _chave: string): Promise<string | null | "erro"> => null,
  ),
  inserts: [] as Array<{ tabela: string; linha: Record<string, unknown> }>,
  historicoExistente: false,
  falharInsert: false,
  falharProfissionais: false,
  profissionaisDoServico: [] as Array<{ professional_id: string }>,
  statusDoAgendamento: "confirmed",
  statusPorId: {} as Record<string, string>,
  filtros: [] as Array<{ tabela: string; coluna: string; valor: unknown }>,
  ordens: [] as Array<{ tabela: string; coluna: string }>,
  origemDaConversa: false,
  reservaDaOrigem: "ag-7",
  /** ids do histórico desta conversa (mais recente primeiro); vazio = só a origem */
  historicoDaConversa: [] as string[],
  horarioDoAgendamento: null as string | null,
  fusoDaLoja: "America/Sao_Paulo" as string | null,
}));

vi.mock("@/lib/realtime/event-emitter.server", () => ({ emitEvent: mocks.emitEvent }));
vi.mock("@/lib/realtime/booking-core.server", async (original) => ({
  // comoUuid é o real; reserva e repetição são dublês
  comoUuid: (await original<typeof import("@/lib/realtime/booking-core.server")>()).comoUuid,
  createBooking: mocks.createBooking,
  repeticaoDaReserva: mocks.repeticaoDaReserva,
}));
// horário ocupado para todo profissional (numa repetição, ocupado pela própria reserva)
vi.mock("@/lib/quest/booking-guard.server", () => ({
  assertSlotAvailable: vi.fn(async () => ({ available: false })),
}));

/** Agendamento gravado (fonte de verdade do histórico). */
const AGENDAMENTO = {
  shop_id: "loja-1",
  professional_id: "prof-real",
  service_id: "serv-1",
  starts_at: "2026-12-01T13:00:00+00:00",
  ends_at: "2026-12-01T13:30:00+00:00",
};

vi.mock("@/integrations/supabase/client.server", () => ({
  supabaseAdmin: {
    from: (tabela: string) => {
      // filtros DESTA consulta (o registro global serve às asserções)
      const daConsulta: Record<string, unknown> = {};
      const resultado = () => {
        if (tabela === "domain_events") {
          // a checagem durável filtra o conversation_id no payload
          if ("payload->>conversation_id" in daConsulta) {
            const todos = mocks.historicoDaConversa.length
              ? mocks.historicoDaConversa
              : mocks.origemDaConversa
                ? [mocks.reservaDaOrigem]
                : [];
            const [de, ate] = (daConsulta.range as [number, number] | undefined) ?? [
              0,
              todos.length,
            ];
            return {
              data: todos.slice(de, ate + 1).map((aggregate_id) => ({ aggregate_id })),
              error: null,
            };
          }
          return { data: mocks.historicoExistente ? [{ id: "h-1" }] : [], error: null };
        }
        if (tabela === "appointments" && "in:id" in daConsulta) {
          // reservas da origem desta conversa (busca única por ids)
          const ids = daConsulta["in:id"] as string[];
          const status = mocks.statusPorId[mocks.reservaDaOrigem] ?? mocks.statusDoAgendamento;
          return {
            data: ids.includes(mocks.reservaDaOrigem)
              ? [
                  {
                    id: mocks.reservaDaOrigem,
                    status,
                    starts_at: mocks.horarioDoAgendamento ?? AGENDAMENTO.starts_at,
                    professional_id: AGENDAMENTO.professional_id,
                  },
                ]
              : [],
            error: null,
          };
        }
        if (tabela === "professional_services" && mocks.falharProfissionais) {
          return { data: null, error: { message: "conexão caiu" } };
        }
        if (tabela === "professional_services") {
          const depois = daConsulta["gt:professional_id"] as string | undefined;
          const limite = (daConsulta.limit as number | undefined) ?? 1_000;
          return {
            data: mocks.profissionaisDoServico
              .filter((p) => !depois || p.professional_id > depois)
              .slice(0, limite),
            error: null,
          };
        }
        return { data: mocks.profissionaisDoServico, error: null };
      };
      const consulta: Record<string, unknown> = {};
      consulta.select = () => consulta;
      consulta.not = () => consulta;
      consulta.in = (coluna: string, valores: string[]) => {
        daConsulta[`in:${coluna}`] = valores;
        return consulta;
      };
      consulta.order = (coluna: string) => {
        mocks.ordens.push({ tabela, coluna });
        return consulta;
      };
      consulta.eq = (coluna: string, valor: string) => {
        mocks.filtros.push({ tabela, coluna, valor });
        daConsulta[coluna] = valor;
        return consulta;
      };
      consulta.abortSignal = () => consulta;
      consulta.gt = (coluna: string, valor: unknown) => {
        daConsulta[`gt:${coluna}`] = valor;
        return consulta;
      };
      consulta.limit = async (n?: number) => {
        daConsulta.limit = n;
        return resultado();
      };
      consulta.range = (de: number, ate: number) => {
        daConsulta.range = [de, ate];
        return consulta;
      };
      consulta.maybeSingle = async () => {
        const id = String(daConsulta.id ?? "");
        const status = mocks.statusPorId[id] ?? mocks.statusDoAgendamento;
        if (tabela === "shops") {
          return { data: { timezone: mocks.fusoDaLoja }, error: null };
        }
        return {
          data:
            tabela === "appointments" && status !== "sumiu"
              ? {
                  id,
                  status,
                  ...AGENDAMENTO,
                  starts_at: mocks.horarioDoAgendamento ?? AGENDAMENTO.starts_at,
                }
              : null,
          error: null,
        };
      };
      consulta.then = (ok: (r: unknown) => unknown) => Promise.resolve(resultado()).then(ok);
      // insert do supabase-js: "thenable" com abortSignal
      consulta.insert = (linha: Record<string, unknown>) => {
        const promessa = inserir(linha);
        return Object.assign(promessa, { abortSignal: () => promessa });
      };
      const inserir = async (linha: Record<string, unknown>) => {
        if (mocks.falharInsert && linha.event_type === "WHATSAPP_BOOKING_CREATED") {
          return { error: { code: "08006", message: "conexão caiu" } };
        }
        mocks.inserts.push({ tabela, linha });
        return { error: null };
      };
      return consulta;
    },
  },
}));

import { executeWhatsAppBooking, instanteDoPedido } from "@/lib/realtime/whatsapp-booking.server";
import { assertSlotAvailable } from "@/lib/quest/booking-guard.server";

/** Histórico de criação gravado (o registro do pedido também vai para domain_events). */
const criados = () =>
  mocks.inserts.filter((i) => i.linha.event_type === "WHATSAPP_BOOKING_CREATED");

function amanha(): string {
  const d = new Date(Date.now() + 48 * 3600_000);
  return d.toISOString().slice(0, 10);
}

const pedido = (professionalId: string, date = amanha()) => ({
  shopId: "loja-1",
  serviceId: "serv-1",
  professionalId,
  date,
  time: "10:00",
  guestName: "Cliente",
  guestPhone: "+5511999999999",
  conversationId: "conv-1",
});

describe("agendamento pelo WhatsApp: notificações saem uma vez só", () => {
  beforeEach(() => {
    mocks.emitEvent.mockClear();
    mocks.createBooking.mockReset();
    mocks.repeticaoDaReserva.mockReset();
    mocks.repeticaoDaReserva.mockResolvedValue(null);
    mocks.inserts.length = 0;
    mocks.filtros.length = 0;
    mocks.ordens.length = 0;
    mocks.historicoExistente = false;
    mocks.falharInsert = false;
    mocks.falharProfissionais = false;
    mocks.profissionaisDoServico = [{ professional_id: "prof-real" }];
    mocks.statusDoAgendamento = "confirmed";
    mocks.statusPorId = {};
    mocks.origemDaConversa = false;
    mocks.reservaDaOrigem = "ag-7";
    mocks.historicoDaConversa = [];
    mocks.horarioDoAgendamento = null;
    mocks.fusoDaLoja = "America/Sao_Paulo";
  });

  it.each(["canceled", "no_show"])(
    "reserva %s no mesmo horário: vira remarcação com chave derivada (não 'já confirmado')",
    async (status) => {
      // só a chave original aponta para a reserva encerrada
      mocks.repeticaoDaReserva.mockImplementation(async (_loja: string, chave: string) =>
        chave.includes("|apos|") ? null : "ag-1",
      );
      mocks.statusDoAgendamento = status;
      mocks.createBooking.mockResolvedValue({ ok: true, appointmentId: "ag-2" });

      const r = await executeWhatsAppBooking(pedido("prof-1"), 30);

      expect(r).toMatchObject({ ok: true, appointmentId: "ag-2" });
      expect(mocks.createBooking).toHaveBeenCalledOnce();
      expect(mocks.createBooking.mock.calls[0]![0]).toMatchObject({
        idempotencyKey: expect.stringContaining("|apos|ag-1"),
      });
    },
  );

  it("repetir a remarcação devolve a nova reserva (chave derivada também é idempotente)", async () => {
    mocks.repeticaoDaReserva.mockImplementation(async (_loja: string, chave: string) =>
      chave.includes("|apos|ag-1") ? "ag-2" : "ag-1",
    );
    // ag-1 cancelada, ag-2 ativa: o mock devolve o status pelo que foi pedido
    mocks.statusPorId = { "ag-1": "canceled", "ag-2": "confirmed" };
    const r = await executeWhatsAppBooking(pedido("prof-1"), 30);
    expect(r).toMatchObject({ ok: true, appointmentId: "ag-2" });
    expect(mocks.createBooking).not.toHaveBeenCalled();
  });

  it("repetição de agendamento cancelado detectada dentro da reserva também não confirma", async () => {
    mocks.statusDoAgendamento = "canceled";
    mocks.createBooking.mockResolvedValue({
      ok: false,
      error: "idempotent_replay",
      replay: { appointmentId: "ag-1" },
    });
    const r = await executeWhatsAppBooking(pedido("prof-1"), 30);
    expect(r).toMatchObject({ ok: false, error: "booking_conflict" });
    expect(criados()).toHaveLength(0);
  });

  it("falha ao conferir a agenda (check_failed): resposta temporária, sem código interno", async () => {
    mocks.createBooking.mockResolvedValue({
      ok: false,
      error: "book_failed",
      rawError: "check_failed",
    });
    const r = await executeWhatsAppBooking(pedido("prof-1"), 30);
    expect(r).toMatchObject({ ok: false, error: "internal_error" });
    expect(JSON.stringify(r)).not.toMatch(/book_failed|check_failed/);
  });

  it("qualquer profissional: o primeiro ocupado (slot_taken) passa para o próximo livre", async () => {
    mocks.profissionaisDoServico = [{ professional_id: "prof-1" }, { professional_id: "prof-2" }];
    mocks.createBooking
      .mockResolvedValueOnce({ ok: false, error: "slot_taken", rawError: null })
      .mockResolvedValueOnce({ ok: true, appointmentId: "ag-2", professionalId: "prof-2" });
    const r = await executeWhatsAppBooking(pedido("any"), 30);
    expect(r).toMatchObject({ ok: true, appointmentId: "ag-2" });
    expect(mocks.createBooking.mock.calls.map((c) => c[0].professionalId)).toEqual([
      "prof-1",
      "prof-2",
    ]);
    // a mesma chave nas duas tentativas (só é gravada quando a reserva dá certo)
    expect(mocks.createBooking.mock.calls[0]![0].idempotencyKey).toBe(
      mocks.createBooking.mock.calls[1]![0].idempotencyKey,
    );
  });

  it("qualquer profissional: todos ocupados -> nenhum disponível, sem tentar além da lista", async () => {
    mocks.profissionaisDoServico = [{ professional_id: "prof-1" }, { professional_id: "prof-2" }];
    mocks.createBooking
      .mockResolvedValueOnce({ ok: false, error: "slot_taken", rawError: null })
      .mockResolvedValueOnce({ ok: false, error: "google_busy", rawError: "google_busy" });
    const r = await executeWhatsAppBooking(pedido("any"), 30);
    expect(r).toMatchObject({ ok: false, error: "no_professional_available" });
    expect(mocks.createBooking).toHaveBeenCalledTimes(2);
  });

  it("qualquer profissional: bloqueio de agenda no primeiro passa ao próximo", async () => {
    mocks.profissionaisDoServico = [{ professional_id: "prof-1" }, { professional_id: "prof-2" }];
    mocks.createBooking
      .mockResolvedValueOnce({ ok: false, error: "blocked", rawError: "blocked" })
      .mockResolvedValueOnce({ ok: true, appointmentId: "ag-2", professionalId: "prof-2" });
    const r = await executeWhatsAppBooking(pedido("any"), 30);
    expect(r).toMatchObject({ ok: true, appointmentId: "ag-2" });
  });

  it("qualquer profissional: só profissionais ativos entram na lista", async () => {
    mocks.createBooking.mockResolvedValue({ ok: true, appointmentId: "ag-1" });
    await executeWhatsAppBooking(pedido("any"), 30);
    expect(mocks.filtros).toContainEqual({
      tabela: "professional_services",
      coluna: "professionals.active",
      valor: true,
    });
  });

  it("qualquer profissional: tenta todos os profissionais de uma loja real (o 11º livre reserva)", async () => {
    mocks.profissionaisDoServico = Array.from({ length: 15 }, (_, i) => ({
      professional_id: `prof-${String(i).padStart(2, "0")}`,
    }));
    for (let i = 0; i < 10; i += 1) {
      mocks.createBooking.mockResolvedValueOnce({ ok: false, error: "slot_taken", rawError: null });
    }
    mocks.createBooking.mockResolvedValueOnce({ ok: true, appointmentId: "ag-11" });
    const r = await executeWhatsAppBooking(pedido("any"), 30);
    expect(r).toMatchObject({ ok: true, appointmentId: "ag-11" });
    expect(mocks.createBooking).toHaveBeenCalledTimes(11);
  });

  it("qualquer profissional: lista muda entre páginas e ninguém é pulado (cursor, não offset)", async () => {
    mocks.profissionaisDoServico = Array.from({ length: 51 }, (_, i) => ({
      professional_id: `prof-${String(i).padStart(2, "0")}`,
    }));
    let chamadas = 0;
    mocks.createBooking.mockImplementation(async () => {
      chamadas += 1;
      // durante a 1ª página, um profissional já tentado é desativado
      if (chamadas === 1) mocks.profissionaisDoServico = mocks.profissionaisDoServico.slice(1);
      return chamadas <= 50
        ? { ok: false, error: "slot_taken", rawError: null }
        : { ok: true, appointmentId: "ag-51" };
    });
    const r = await executeWhatsAppBooking(pedido("any"), 30);
    expect(r).toMatchObject({ ok: true, appointmentId: "ag-51" });
    expect(mocks.createBooking.mock.calls.at(-1)![0].professionalId).toBe("prof-50");
  });

  it("qualquer profissional: lista em páginas; o 51º (2ª página) livre reserva", async () => {
    mocks.profissionaisDoServico = Array.from({ length: 51 }, (_, i) => ({
      professional_id: `prof-${String(i).padStart(2, "0")}`,
    }));
    for (let i = 0; i < 50; i += 1) {
      mocks.createBooking.mockResolvedValueOnce({ ok: false, error: "slot_taken", rawError: null });
    }
    mocks.createBooking.mockResolvedValueOnce({ ok: true, appointmentId: "ag-51" });
    const r = await executeWhatsAppBooking(pedido("any"), 30);
    expect(r).toMatchObject({ ok: true, appointmentId: "ag-51" });
    expect(mocks.createBooking).toHaveBeenCalledTimes(51);
  });

  it("qualquer profissional: para no primeiro que reservar (não tenta os demais)", async () => {
    mocks.profissionaisDoServico = [{ professional_id: "prof-1" }, { professional_id: "prof-2" }];
    mocks.createBooking.mockResolvedValue({
      ok: true,
      appointmentId: "ag-1",
      professionalId: "prof-1",
    });
    const r = await executeWhatsAppBooking(pedido("any"), 30);
    expect(r).toMatchObject({ ok: true, appointmentId: "ag-1" });
    expect(mocks.createBooking).toHaveBeenCalledOnce();
  });

  it("qualquer profissional: consulta os profissionais em ordem estável", async () => {
    mocks.createBooking.mockResolvedValue({ ok: true, appointmentId: "ag-1" });
    await executeWhatsAppBooking(pedido("any"), 30);
    expect(mocks.ordens).toContainEqual({
      tabela: "professional_services",
      coluna: "professional_id",
    });
  });

  it("qualquer profissional: agenda sem conferência é falha temporária, não lotação", async () => {
    mocks.createBooking.mockResolvedValue({
      ok: false,
      error: "book_failed",
      rawError: "check_failed",
    });
    const r = await executeWhatsAppBooking(pedido("any"), 30);
    expect(r).toMatchObject({ ok: false, error: "internal_error" });
    expect(mocks.createBooking).toHaveBeenCalledOnce();
  });

  it("outro erro da reserva não vaza o código interno na mensagem ao cliente", async () => {
    mocks.createBooking.mockResolvedValue({ ok: false, error: "book_failed", rawError: "x" });
    const r = await executeWhatsAppBooking(pedido("prof-1"), 30);
    expect(r).toMatchObject({ ok: false, error: "booking_conflict" });
    expect((r as { message: string }).message).not.toMatch(/book_failed/);
  });

  it("falha ao conferir a repetição: pede nova tentativa, sem reservar nem emitir", async () => {
    mocks.repeticaoDaReserva.mockResolvedValue("erro");
    const r = await executeWhatsAppBooking(pedido("any"), 30);
    expect(r).toMatchObject({ ok: false, error: "internal_error" });
    expect(mocks.createBooking).not.toHaveBeenCalled();
    expect(mocks.emitEvent).not.toHaveBeenCalled();
  });

  it("repetição não emite WHATSAPP_BOOKING_REQUESTED de novo (sem outbox repetido)", async () => {
    mocks.repeticaoDaReserva.mockResolvedValue("ag-1");
    await executeWhatsAppBooking(pedido("any"), 30);
    expect(mocks.emitEvent).not.toHaveBeenCalled();
  });

  it("não pede Google nem push além do trigger do banco", async () => {
    mocks.createBooking.mockResolvedValue({ ok: true, appointmentId: "ag-1" });

    const r = await executeWhatsAppBooking(pedido("prof-1"), 30);

    expect(r.ok).toBe(true);
    // A RPC emit_domain_event grava SEMPRE realtime, google_sync e push; o
    // trigger trg_appointment_event já gravou os três para este agendamento.
    // Logo, nenhum evento de domínio pode ser emitido para o agendamento criado.
    const tipos = mocks.emitEvent.mock.calls.map(
      (c) => ((c as unknown[])[0] as { eventType: string }).eventType,
    );
    expect(tipos).not.toContain("WHATSAPP_BOOKING_CREATED");
    for (const call of mocks.emitEvent.mock.calls) {
      const o = (call as unknown[])[0] as { aggregateId: string };
      expect(o.aggregateId).not.toBe("ag-1");
    }
    // o marcador de origem é gravado pela RPC book_appointment_whatsapp, na
    // MESMA transação da reserva: o código só passa a conversa e não grava nada
    // separado depois (uma falha ali deixaria reserva sem marcador)
    expect(mocks.createBooking.mock.calls[0]![0]).toMatchObject({
      whatsappConversationId: "conv-1",
      guest: expect.objectContaining({ phone: "+5511999999999" }),
    });
    expect(criados()).toEqual([]);
  });

  it("D6: repetição com profissional 'qualquer' e horário já ocupado repõe o histórico", async () => {
    // a reserva já existe; o horário está ocupado (por ela mesma)
    mocks.repeticaoDaReserva.mockResolvedValue("ag-1");

    const r = await executeWhatsAppBooking(pedido("any"), 30);

    expect(r).toMatchObject({ ok: true, appointmentId: "ag-1" });
    // não tentou reservar de novo
    expect(mocks.createBooking).not.toHaveBeenCalled();
    expect(criados()).toHaveLength(1);
    expect(criados()[0]!.linha).toMatchObject({
      aggregate_id: "ag-1",
      source: "whatsapp",
      payload: expect.objectContaining({
        professional_id: "prof-real",
        starts_at: AGENDAMENTO.starts_at,
      }),
    });
  });

  it("sem repetição, 'qualquer' com horário ocupado continua recusando", async () => {
    mocks.createBooking.mockResolvedValue({
      ok: false,
      error: "google_busy",
      rawError: "google_busy",
    });
    const r = await executeWhatsAppBooking(pedido("any"), 30);
    expect(r).toMatchObject({ ok: false, error: "no_professional_available" });
    expect(criados()).toHaveLength(0);
  });

  it("repetição reconhecida mesmo depois do horário (a data já passou)", async () => {
    mocks.repeticaoDaReserva.mockResolvedValue("ag-1");
    const ontem = new Date(Date.now() - 48 * 3600_000).toISOString().slice(0, 10);
    const r = await executeWhatsAppBooking(pedido("prof-1", ontem), 30);
    expect(r).toMatchObject({ ok: true, appointmentId: "ag-1" });
  });

  it("repetição não duplica o histórico que já existe", async () => {
    mocks.repeticaoDaReserva.mockResolvedValue("ag-1");
    mocks.historicoExistente = true;
    await executeWhatsAppBooking(pedido("any"), 30);
    expect(criados()).toHaveLength(0);
  });

  it("repetição detectada só dentro da reserva (corrida) também repõe o histórico", async () => {
    mocks.createBooking.mockResolvedValue({
      ok: false,
      error: "idempotent_replay",
      replay: { appointmentId: "ag-1" },
    });
    await executeWhatsAppBooking(pedido("prof-1"), 30);
    expect(criados()).toHaveLength(1);
    expect(criados()[0]!.linha).toMatchObject({ aggregate_id: "ag-1" });
  });
  it("pedido novo vai para o histórico sem a RPC (nenhuma entrada de outbox)", async () => {
    mocks.createBooking.mockResolvedValue({ ok: true, appointmentId: "ag-1" });
    await executeWhatsAppBooking(pedido("prof-1"), 30);
    expect(mocks.emitEvent).not.toHaveBeenCalled();
    expect(mocks.inserts.map((i) => i.tabela)).not.toContain("outbox_events");
    expect(mocks.inserts.map((i) => i.linha.event_type)).toContain("WHATSAPP_BOOKING_REQUESTED");
  });

  it("isolamento por loja: toda leitura de reserva e de histórico filtra a loja do pedido", async () => {
    mocks.repeticaoDaReserva.mockResolvedValue("ag-1");
    await executeWhatsAppBooking(pedido("any"), 30);
    const de = (tabela: string, coluna: string) =>
      mocks.filtros.filter((f) => f.tabela === tabela && f.coluna === coluna).map((f) => f.valor);
    // appointments: situação da reserva e dados do histórico, sempre pela loja
    expect(de("appointments", "shop_id").length).toBeGreaterThanOrEqual(2);
    expect(new Set(de("appointments", "shop_id"))).toEqual(new Set(["loja-1"]));
    // domain_events: a checagem de existência do histórico filtra o tenant
    expect(de("domain_events", "tenant_id")).toEqual(["loja-1"]);
    // e o histórico gravado é da loja do pedido
    expect(criados()[0]!.linha).toMatchObject({ tenant_id: "loja-1" });
  });
  it("conversa com espaços vira a mesma forma canônica na chave, na checagem durável e no núcleo", async () => {
    mocks.createBooking.mockResolvedValue({ ok: true, appointmentId: "ag-1" });
    await executeWhatsAppBooking({ ...pedido("prof-1"), conversationId: "  conv-1 \n" }, 30);
    const enviado = mocks.createBooking.mock.calls[0]![0];
    expect(enviado.whatsappConversationId).toBe("conv-1");
    expect(enviado.idempotencyKey.startsWith("wa|conv-1|")).toBe(true);
    const conversaFiltrada = mocks.filtros
      .filter((f) => f.tabela === "domain_events" && f.coluna === "payload->>conversation_id")
      .map((f) => f.valor);
    expect(conversaFiltrada.length).toBeGreaterThan(0);
    expect(new Set(conversaFiltrada)).toEqual(new Set(["conv-1"]));
  });

  it.each([undefined, null, 42, "", "   "])(
    "conversa malformada (%j) é recusada sem exceção e sem consulta alguma",
    async (conversa) => {
      const r = await executeWhatsAppBooking(
        { ...pedido("prof-1"), conversationId: conversa as unknown as string },
        30,
      );
      expect(r).toMatchObject({ ok: false, error: "validation_error" });
      expect(mocks.repeticaoDaReserva).not.toHaveBeenCalled();
      expect(mocks.createBooking).not.toHaveBeenCalled();
      expect(mocks.inserts).toHaveLength(0);
    },
  );

  it("reserva apagada (sumiu) no mesmo horário: também vira remarcação", async () => {
    mocks.repeticaoDaReserva.mockImplementation(async (_loja: string, chave: string) =>
      chave.includes("|apos|") ? null : "ag-1",
    );
    mocks.statusDoAgendamento = "sumiu";
    mocks.createBooking.mockResolvedValue({ ok: true, appointmentId: "ag-2" });
    const r = await executeWhatsAppBooking(pedido("prof-1"), 30);
    expect(r).toMatchObject({ ok: true, appointmentId: "ag-2" });
    expect(mocks.createBooking.mock.calls[0]![0]).toMatchObject({
      idempotencyKey: expect.stringContaining("|apos|ag-1"),
    });
  });

  it("cadeia longa de remarcações do mesmo horário para sem reservar", async () => {
    // toda chave (original e derivadas) aponta para uma reserva cancelada
    let n = 0;
    mocks.repeticaoDaReserva.mockImplementation(async () => `ag-c${n++}`);
    mocks.statusDoAgendamento = "canceled";
    const r = await executeWhatsAppBooking(pedido("prof-1"), 30);
    expect(r).toMatchObject({ ok: false, error: "internal_error" });
    expect(mocks.createBooking).not.toHaveBeenCalled();
  });
  it("reserva pendente no mesmo horário é repetição (confirma, não remarca)", async () => {
    mocks.repeticaoDaReserva.mockResolvedValue("ag-1");
    mocks.statusDoAgendamento = "pending";
    const r = await executeWhatsAppBooking(pedido("any"), 30);
    expect(r).toMatchObject({ ok: true, appointmentId: "ag-1" });
    expect(mocks.createBooking).not.toHaveBeenCalled();
  });

  it("registro do pedido usa uuid próprio como agregado (id da conversa no payload)", async () => {
    mocks.createBooking.mockResolvedValue({ ok: true, appointmentId: "ag-1" });
    await executeWhatsAppBooking(pedido("prof-1"), 30);
    const req = mocks.inserts.find((i) => i.linha.event_type === "WHATSAPP_BOOKING_REQUESTED");
    expect(req).toBeDefined();
    expect(String(req!.linha.aggregate_id)).toMatch(/^[0-9a-f-]{36}$/);
    expect(req!.linha.payload).toMatchObject({ conversation_id: "conv-1" });
  });
  it("reserva concluída no mesmo horário é a mesma reserva (repetição, sem remarcar)", async () => {
    mocks.repeticaoDaReserva.mockResolvedValue("ag-1");
    mocks.statusDoAgendamento = "completed";
    const r = await executeWhatsAppBooking(pedido("prof-1"), 30);
    expect(r).toMatchObject({ ok: true, appointmentId: "ag-1" });
    expect(mocks.createBooking).not.toHaveBeenCalled();
  });

  it("outro serviço no mesmo horário e conversa não é repetição (a chave inclui o serviço)", async () => {
    mocks.repeticaoDaReserva.mockImplementation(async (_loja: string, chave: string) =>
      chave.includes("|serv-1|") ? "ag-1" : null,
    );
    mocks.createBooking.mockResolvedValue({ ok: true, appointmentId: "ag-9" });
    const r = await executeWhatsAppBooking({ ...pedido("prof-1"), serviceId: "serv-2" }, 30);
    expect(r).toMatchObject({ ok: true, appointmentId: "ag-9" });
    expect(mocks.createBooking.mock.calls[0]![0]).toMatchObject({
      idempotencyKey: expect.stringContaining("|serv-2|prof-1"),
    });
  });
  it("repetição depois de 24 h (registro de idempotência expirado) é reconhecida pelo histórico", async () => {
    // sem registro de idempotência; existe reserva ativa com origem nesta conversa
    mocks.repeticaoDaReserva.mockResolvedValue(null);
    mocks.origemDaConversa = true;
    // o agendamento da origem é exatamente o horário pedido
    mocks.horarioDoAgendamento = instanteDoPedido({ date: amanha(), time: "10:00" }).toISOString();
    const r = await executeWhatsAppBooking(pedido("any"), 30);
    expect(r).toMatchObject({ ok: true, appointmentId: "ag-7" });
    expect(mocks.createBooking).not.toHaveBeenCalled();
  });

  it("reserva do mesmo horário de OUTRA conversa não é repetição desta", async () => {
    mocks.repeticaoDaReserva.mockResolvedValue(null);
    mocks.origemDaConversa = false;
    mocks.createBooking.mockResolvedValue({ ok: true, appointmentId: "ag-8" });
    const r = await executeWhatsAppBooking(pedido("prof-1"), 30);
    expect(r).toMatchObject({ ok: true, appointmentId: "ag-8" });
  });
  it("histórico desta conversa em OUTRO horário não é repetição", async () => {
    mocks.repeticaoDaReserva.mockResolvedValue(null);
    mocks.origemDaConversa = true; // a conversa tem uma reserva, mas noutro horário
    mocks.createBooking.mockResolvedValue({ ok: true, appointmentId: "ag-8" });
    const r = await executeWhatsAppBooking(pedido("prof-1"), 30);
    expect(r).toMatchObject({ ok: true, appointmentId: "ag-8" });
  });

  it("profissional qualquer: só procura profissionais desta loja", async () => {
    mocks.createBooking.mockResolvedValue({ ok: true, appointmentId: "ag-1" });
    await executeWhatsAppBooking(pedido("any"), 30);
    const daLoja = mocks.filtros.filter(
      (f) => f.tabela === "professional_services" && f.coluna === "shop_id",
    );
    expect(daLoja.map((f) => f.valor)).toEqual(["loja-1"]);
  });
  it("mesmo horário com OUTRO profissional não é repetição da reserva da conversa", async () => {
    mocks.repeticaoDaReserva.mockResolvedValue(null);
    mocks.origemDaConversa = true;
    mocks.horarioDoAgendamento = instanteDoPedido({ date: amanha(), time: "10:00" }).toISOString();
    mocks.createBooking.mockResolvedValue({ ok: true, appointmentId: "ag-B" });
    // a reserva da conversa é com prof-real; o pedido é com prof-B
    const r = await executeWhatsAppBooking(pedido("prof-B"), 30);
    expect(r).toMatchObject({ ok: true, appointmentId: "ag-B" });
    expect(mocks.createBooking).toHaveBeenCalledOnce();
  });

  it("mesmo horário com o MESMO profissional é repetição (reconhecida pelo histórico)", async () => {
    mocks.repeticaoDaReserva.mockResolvedValue(null);
    mocks.origemDaConversa = true;
    mocks.horarioDoAgendamento = instanteDoPedido({ date: amanha(), time: "10:00" }).toISOString();
    const r = await executeWhatsAppBooking(pedido("prof-real"), 30);
    expect(r).toMatchObject({ ok: true, appointmentId: "ag-7" });
    expect(mocks.createBooking).not.toHaveBeenCalled();
  });
  it("histórico longo: a reserva na 150ª posição ainda é achada (paginação até o fim)", async () => {
    mocks.repeticaoDaReserva.mockResolvedValue(null);
    mocks.historicoDaConversa = [
      ...Array.from({ length: 149 }, (_, i) => `antiga-${i}`),
      mocks.reservaDaOrigem,
    ];
    mocks.horarioDoAgendamento = instanteDoPedido({ date: amanha(), time: "10:00" }).toISOString();
    const r = await executeWhatsAppBooking(pedido("any"), 30);
    expect(r).toMatchObject({ ok: true, appointmentId: "ag-7" });
    expect(mocks.createBooking).not.toHaveBeenCalled();
  });
  it("loja em outro fuso: a reserva usa o fuso da loja (o mesmo do motor de horários)", async () => {
    mocks.fusoDaLoja = "America/Manaus";
    mocks.createBooking.mockResolvedValue({ ok: true, appointmentId: "ag-1" });
    await executeWhatsAppBooking({ ...pedido("prof-1"), time: "10:00" }, 30);
    expect(mocks.createBooking.mock.calls[0]![0]).toMatchObject({
      startsAt: instanteDoPedido({ date: amanha(), time: "10:00" }, "America/Manaus").toISOString(),
    });
    expect(
      instanteDoPedido({ date: "2026-12-01", time: "10:00" }, "America/Manaus").toISOString(),
    ).toBe("2026-12-01T14:00:00.000Z");
  });

  it("loja em Manaus: confirmação e horários alternativos saem no fuso da loja", async () => {
    mocks.fusoDaLoja = "America/Manaus";
    mocks.createBooking.mockResolvedValue({ ok: true, appointmentId: "ag-1" });
    const ok = await executeWhatsAppBooking({ ...pedido("prof-1"), time: "10:00" }, 30);
    expect((ok as { message: string }).message).toMatch(/10:00/);

    mocks.createBooking.mockReset();
    mocks.createBooking.mockResolvedValue({
      ok: false,
      error: "slot_taken",
      rawError: null,
      nextAvailable: [
        instanteDoPedido({ date: amanha(), time: "11:30" }, "America/Manaus").toISOString(),
      ],
    });
    const conflito = await executeWhatsAppBooking({ ...pedido("prof-1"), time: "10:00" }, 30);
    expect((conflito as { message: string }).message).toMatch(/11:30/);
  });

  it.each([null, "", "Fuso/Inexistente"])(
    "fuso da loja inválido (%s): falha temporária, sem reservar",
    async (fuso) => {
      mocks.fusoDaLoja = fuso;
      const r = await executeWhatsAppBooking(pedido("prof-1"), 30);
      expect(r).toMatchObject({ ok: false, error: "internal_error" });
      expect(mocks.createBooking).not.toHaveBeenCalled();
    },
  );

  it("pedido de outro horário não casa com reserva correta cujo instante UTC coincide", async () => {
    mocks.historicoDaConversa = [mocks.reservaDaOrigem];
    // reserva correta das 10:00 em São Paulo = 13:00Z
    mocks.horarioDoAgendamento = instanteDoPedido({ date: amanha(), time: "10:00" }).toISOString();
    mocks.createBooking.mockResolvedValue({ ok: true, appointmentId: "ag-novo" });
    // pedido das 13:00 (13:00 no fuso do processo UTC seria o mesmo 13:00Z)
    const r = await executeWhatsAppBooking({ ...pedido("prof-real"), time: "13:00" }, 30);
    expect(r).toMatchObject({ ok: true, appointmentId: "ag-novo" });
    expect(mocks.createBooking).toHaveBeenCalledOnce();
  });

  it("instanteDoPedido: hora de parede de São Paulo, qualquer que seja o fuso do processo", () => {
    expect(instanteDoPedido({ date: "2026-12-01", time: "10:00" }).toISOString()).toBe(
      "2026-12-01T13:00:00.000Z",
    );
    // perto da meia-noite: 23:30 do dia 1 em São Paulo já é dia 2 em UTC
    expect(instanteDoPedido({ date: "2026-12-01", time: "23:30" }).toISOString()).toBe(
      "2026-12-02T02:30:00.000Z",
    );
    expect(Number.isNaN(instanteDoPedido({ date: "2026-13-01", time: "10:00" }).getTime())).toBe(
      true,
    );
    expect(Number.isNaN(instanteDoPedido({ date: "2026-12-01", time: "25:70" }).getTime())).toBe(
      true,
    );
    expect(Number.isNaN(instanteDoPedido({ date: "2026-12-01", time: "10h" }).getTime())).toBe(
      true,
    );
  });

  it("a reserva recebe o MESMO instante que a checagem durável compara (instanteDoPedido)", async () => {
    mocks.createBooking.mockResolvedValue({ ok: true, appointmentId: "ag-1" });
    const p = pedido("prof-1");
    await executeWhatsAppBooking(p, 30);
    expect(mocks.createBooking.mock.calls[0]![0]).toMatchObject({
      startsAt: instanteDoPedido(p).toISOString(),
    });
  });

  it("depois de remarcar, com o registro derivado expirado, a reserva remarcada é reconhecida", async () => {
    // chave original -> ag-1 (cancelada); derivada já expirou (null)
    mocks.repeticaoDaReserva.mockImplementation(async (_loja: string, chave: string) =>
      chave.includes("|apos|") ? null : "ag-1",
    );
    mocks.statusPorId = { "ag-1": "canceled", "ag-2": "confirmed" };
    // o histórico da conversa tem a remarcação ag-2 no horário pedido
    mocks.reservaDaOrigem = "ag-2";
    mocks.origemDaConversa = true;
    mocks.horarioDoAgendamento = instanteDoPedido(pedido("any")).toISOString();
    const r = await executeWhatsAppBooking(pedido("any"), 30);
    expect(r).toMatchObject({ ok: true, appointmentId: "ag-2" });
    expect(mocks.createBooking).not.toHaveBeenCalled();
  });
  it("repetição cujo reparo do marcador falha NÃO confirma (pede nova tentativa)", async () => {
    mocks.repeticaoDaReserva.mockResolvedValue("ag-1");
    mocks.falharInsert = true;
    const r = await executeWhatsAppBooking(pedido("any"), 30);
    expect(r).toMatchObject({ ok: false, error: "internal_error" });
    expect(mocks.createBooking).not.toHaveBeenCalled();
  });
  it("erro ao ler os profissionais do serviço pede nova tentativa (não diz que ninguém está livre)", async () => {
    mocks.falharProfissionais = true;
    const r = await executeWhatsAppBooking(pedido("any"), 30);
    expect(r).toMatchObject({ ok: false, error: "internal_error" });
    expect(mocks.createBooking).not.toHaveBeenCalled();
  });
});
