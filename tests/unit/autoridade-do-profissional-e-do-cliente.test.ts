import { beforeEach, describe, expect, it, vi } from "vitest";

import { makeSupabaseMock } from "../setup/supabase-mock";

/*
 * R64, item 4: o que o profissional, o cliente e uma conta de fora NÃO alcançam pelas funções do servidor.
 *   V12: a falta (prévia, lista e registro) é da equipe, ou do profissional no atendimento DELE;
 *   V14: a conversão de venda vem de um agendamento real de quem é da loja;
 *   V19: o profissional não encerra recomendação da loja;
 *   V23: o cliente não dispara à equipe um aviso de cancelamento.
 */
const m = vi.hoisted(() => ({ admin: null as unknown, push: vi.fn(), converter: vi.fn() }));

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
vi.mock("@/integrations/supabase/auth-middleware", () => ({
  requireSupabaseAuth: {},
  requireSupabaseAuthOuSuporte: {},
}));
vi.mock("@/integrations/supabase/client.server", () => ({
  get supabaseAdmin() {
    return m.admin;
  },
}));
vi.mock("@/lib/infra/push.server", () => ({ sendPushToShop: m.push }));
vi.mock("@/lib/infra/rate-limit.server", () => ({
  checkRateLimit: async () => ({ allowed: true, count: 1, retryAfter: 0 }),
}));
vi.mock("@/lib/sofia/sofia-sales-hint-persistence.server", () => ({
  attemptOpportunityConversion: m.converter,
}));

const { previaDaFalta, faltasSemRegistro, recordNoShow } =
  await import("@/lib/financeiro/revenue-protection.functions");
const { notifyBookingForConversion } = await import("@/lib/sofia/sofia-sales-conversion.functions");
const { notifyAppointmentFn } = await import("@/lib/infra/push.functions");
const { updateSofiaActionRecommendationStatus } =
  await import("@/lib/sofia/sofia-action-review.functions");

const LOJA = "11111111-1111-4111-8111-111111111111";
const OUTRA = "22222222-2222-4222-8222-222222222222";
const DA_ANA = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const DO_BETO = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const REC = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const ontem = new Date(Date.now() - 86_400_000).toISOString();

type Papel = "recepcao" | "profissional" | "cliente";
let admin: ReturnType<typeof makeSupabaseMock>;

/** chama a função como a conta `ana`: ligada à ficha da Ana quando o papel é profissional */
const como = (papel: Papel, fn: unknown, data: unknown) => {
  const rpc = {
    is_shop_staff: () => papel === "recepcao",
    is_shop_member: () => papel !== "cliente",
    has_role: () => false,
  };
  const supabase = makeSupabaseMock(
    { appointments: admin.tabelas.appointments! },
    { gravar: true, rpc },
  );
  return (fn as (a: unknown) => Promise<Record<string, unknown>>)({
    data,
    context: { userId: "ana", supabase, claims: { aal: "aal1" } },
  });
};

beforeEach(() => {
  m.push.mockReset().mockResolvedValue({ ok: true, sent: 1, failed: 0 });
  m.converter.mockReset().mockResolvedValue({ converted: 1 });
  const falta = (id: string, professional_id: string, cliente: string) => ({
    id,
    shop_id: LOJA,
    professional_id,
    client_id: `ficha-${cliente}`,
    status: "no_show",
    price: 80,
    starts_at: ontem,
    created_at: ontem,
    client: { name: cliente, user_id: "ana", auth_user_id: "ana" },
    service: { name: "Corte" },
  });
  admin = makeSupabaseMock(
    {
      appointments: [
        falta(DA_ANA, "prof-ana", "Cliente da Ana"),
        falta(DO_BETO, "prof-beto", "Cliente do Beto"),
      ],
      professionals: [
        { id: "prof-ana", shop_id: LOJA, user_id: "ana" },
        { id: "prof-beto", shop_id: LOJA, user_id: "beto" },
        // a mesma conta com ficha em OUTRA loja: não vale aqui
        { id: "prof-ana-2", shop_id: OUTRA, user_id: "ana" },
      ],
      barber_cancellation_policies: [{ shop_id: LOJA, no_show_percent: 50, enabled: true }],
      barber_no_show_events: [],
      shops: [{ id: LOJA, timezone: "America/Sao_Paulo" }],
      sofia_action_recommendations: [
        { id: REC, shop_id: LOJA, status: "recommended", created_at: ontem },
      ],
      sofia_action_review_log: [],
    },
    {
      gravar: true,
      rpc: {
        brizu_gravar_evento_de_falta: () => ({
          ok: true,
          event_id: "evt",
          ja_registrada: false,
          charge_amount: 40,
          charge_percent: 50,
        }),
        brizu_sinal_do_atendimento: () => 0,
      },
    },
  );
  m.admin = admin;
});

const registros = () =>
  admin.chamadasRpc.filter((c) => c.nome === "brizu_gravar_evento_de_falta").length;

describe("V12: a falta do colega", () => {
  it("o profissional lista só as dele; a recepção, todas", async () => {
    const dele = await como("profissional", faltasSemRegistro, { shopId: LOJA });
    expect((dele.faltas as Array<{ cliente: string }>).map((f) => f.cliente)).toEqual([
      "Cliente da Ana",
    ]);
    const todas = await como("recepcao", faltasSemRegistro, { shopId: LOJA });
    expect(todas.faltas as unknown[]).toHaveLength(2);
    expect(await como("cliente", faltasSemRegistro, { shopId: LOJA })).toMatchObject({ ok: false });
  });

  it("o profissional não registra nem vê o valor da falta do colega; a dele, sim", async () => {
    await expect(como("profissional", recordNoShow, { appointmentId: DO_BETO })).rejects.toThrow(
      "forbidden",
    );
    expect(registros()).toBe(0);
    const previa = (id: string) =>
      como("profissional", previaDaFalta, { shopId: LOJA, appointmentId: id });
    expect(await previa(DO_BETO)).toEqual({ ok: false, code: "NOT_FOUND" });
    expect(await previa(DA_ANA)).toMatchObject({ ok: true, amount: 40 });
    await como("profissional", recordNoShow, { appointmentId: DA_ANA });
    expect(registros()).toBe(1);
  });

  it("a recepção registra a de qualquer profissional; a conta de fora, nenhuma", async () => {
    await como("recepcao", recordNoShow, { appointmentId: DO_BETO });
    expect(registros()).toBe(1);
    await expect(como("cliente", recordNoShow, { appointmentId: DA_ANA })).rejects.toThrow(
      "forbidden",
    );
    expect(registros()).toBe(1);
  });
});

describe("V14: conversão de venda", () => {
  it("conta sem vínculo com a loja não converte nada", async () => {
    const r = await como("cliente", notifyBookingForConversion, {
      shopId: LOJA,
      appointmentId: DA_ANA,
    });
    expect(r).toMatchObject({ ok: false, converted: 0, reason: "forbidden" });
    expect(m.converter).not.toHaveBeenCalled();
  });

  it("sem agendamento real, de outra loja ou cancelado: não converte", async () => {
    const avisar = (shopId: string, appointmentId: string) =>
      como("recepcao", notifyBookingForConversion, { shopId, appointmentId });
    expect(await avisar(LOJA, REC)).toMatchObject({ ok: false, reason: "sem_agendamento" });
    expect(await avisar(OUTRA, DA_ANA)).toMatchObject({ ok: false, reason: "sem_agendamento" });
    admin.tabelas.appointments![0]!.status = "canceled";
    expect(await avisar(LOJA, DA_ANA)).toMatchObject({ ok: false, reason: "sem_agendamento" });
    expect(m.converter).not.toHaveBeenCalled();
  });

  it("agendamento real: o cliente e a hora vêm do registro", async () => {
    const r = await como("recepcao", notifyBookingForConversion, {
      shopId: LOJA,
      appointmentId: DA_ANA,
      customerId: "de-outra-pessoa",
    });
    expect(r).toMatchObject({ ok: true, converted: 1 });
    expect(m.converter).toHaveBeenCalledWith(
      expect.objectContaining({
        shopId: LOJA,
        customerId: "ficha-Cliente da Ana",
        bookingCreatedAt: new Date(ontem),
      }),
    );
  });
});

describe("V19: recomendação da loja", () => {
  const encerrar = (papel: Papel) =>
    como(papel, updateSofiaActionRecommendationStatus, {
      recommendationId: REC,
      newStatus: "dismissed",
    });
  const situacao = () => admin.tabelas.sofia_action_recommendations![0]!.status;

  it("o profissional não encerra; a recepção encerra", async () => {
    expect(await encerrar("profissional")).toMatchObject({ ok: false, code: "forbidden" });
    expect(situacao()).toBe("recommended");
    expect(await encerrar("recepcao")).toMatchObject({ ok: true });
    expect(situacao()).toBe("dismissed");
  });
});

describe("V23: aviso à equipe", () => {
  const avisar = (papel: Papel) =>
    como(papel, notifyAppointmentFn, { shopId: LOJA, appointmentId: DA_ANA, kind: "cancelled" });

  it("o cliente dono do horário não manda 'cancelado' à equipe; quem é da equipe, só se cancelou", async () => {
    expect(await avisar("cliente")).toEqual({ ok: false, error: "forbidden" });
    expect(await avisar("profissional")).toEqual({ ok: false, error: "situacao_diferente" });
    expect(m.push).not.toHaveBeenCalled();
    admin.tabelas.appointments![0]!.status = "canceled";
    expect(await avisar("recepcao")).toMatchObject({ ok: true });
    expect(m.push).toHaveBeenCalledTimes(1);
  });
});
