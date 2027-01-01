import { beforeEach, describe, expect, it, vi } from "vitest";
import { OutboxDeliveryUncertainError } from "@/lib/realtime/delivery-uncertain.server";
import { makeSupabaseMock } from "../setup/supabase-mock";

/*
 * Mock único do Supabase em modo estrito (correção 11): agendamentos,
 * clientes, profissionais e lojas são tabelas de verdade (duas lojas), então o
 * teste confere QUEM recebe e o que fica gravado — e não a ordem das consultas.
 * O canal de Realtime não é tabela: é pendurado no mesmo cliente.
 */
type Event = {
  id: string;
  tenant_id: string;
  event_id: string;
  event_type: string;
  aggregate_id: string;
  payload: Record<string, unknown>;
};
const state = vi.hoisted(() => ({
  sb: null as null | ReturnType<typeof import("../setup/supabase-mock").makeSupabaseMock>,
  handlers: new Map<string, (event: Event) => Promise<void>>(),
  send: vi.fn(),
  removeChannel: vi.fn(),
  channel: vi.fn(),
  sendText: vi.fn(),
  push: vi.fn(),
  upsert: vi.fn(),
  remove: vi.fn(),
  metric: vi.fn(),
  log: vi.fn(),
  contatos: vi.fn(),
  campanha: vi.fn(),
  email: vi.fn(),
}));
vi.mock("@/lib/email/send.server", () => ({ sendEmail: state.email }));
vi.mock("@/lib/realtime/campanha-whatsapp.server", () => ({ entregarCampanha: state.campanha }));
vi.mock("@/lib/realtime/outbox-consumer.server", () => ({
  registerChannelHandler: (key: string, handler: (event: Event) => Promise<void>) =>
    state.handlers.set(key, handler),
}));
vi.mock("@/integrations/supabase/client.server", () => ({
  get supabaseAdmin() {
    return state.sb;
  },
}));
vi.mock("@/lib/realtime/observability.server", () => ({
  logEvent: state.log,
  logError: vi.fn(),
  metricCounter: state.metric,
  METRICS: {
    GOOGLE_SYNC_SUCCESSES: "g-success",
    GOOGLE_SYNC_FAILURES: "g-failure",
    PUSH_DISPATCHED: "push",
    PUSH_FAILED: "push-failed",
  },
}));
vi.mock("@/lib/atendimento/whatsapp-hub.server", () => ({ sendText: state.sendText }));
vi.mock("@/lib/infra/push.server", () => ({
  sendPushToUser: state.push,
  isPushConfigured: () => true,
}));
vi.mock("@/lib/google/google-calendar.server", () => ({
  upsertEventForAppointment: state.upsert,
  deleteEventForAppointment: state.remove,
}));
vi.mock("@/lib/clientes/google-contatos.server", () => ({
  sincronizarClienteNoGoogle: state.contatos,
}));
import "@/lib/realtime/channel-handlers.server";

const event: Event = {
  id: "outbox-a",
  tenant_id: "shop-a",
  event_id: "event-a",
  event_type: "APPOINTMENT_CANCELLED",
  aggregate_id: "appointment-a",
  payload: { appointment_id: "appointment-a", shop_id: "shop-a", client_id: "client-a" },
};
/** o push de um agendamento novo: o tipo que o gatilho do banco grava */
const criado: Event = { ...event, event_type: "APPOINTMENT_CREATED" };
const deliver = (channel: string, value = channel === "push" ? criado : event) =>
  state.handlers.get(channel)!(value);

type Extra = Parameters<typeof makeSupabaseMock>[1];
/** Duas lojas; os mesmos nomes de pessoas nas duas, para provar o escopo por loja. */
function montar(
  extra: Extra = {},
  ajuste: (t: Record<string, Record<string, unknown>[]>) => void = () => {},
) {
  const tabelas: Record<string, Record<string, unknown>[]> = {
    appointments: [
      {
        id: "appointment-a",
        shop_id: "shop-a",
        client_id: "client-a",
        professional_id: "pro-a",
        sync_status: null,
      },
      {
        id: "appointment-b",
        shop_id: "shop-b",
        client_id: "client-b",
        professional_id: "pro-b",
        sync_status: null,
      },
      // agendamento de OUTRA loja que aponta para pessoas desta (dado corrompido
      // ou id forjado): só o escopo da leitura do agendamento barra o aviso
      {
        id: "appointment-c",
        shop_id: "shop-b",
        client_id: "client-a",
        professional_id: "pro-a",
        sync_status: null,
      },
    ],
    clients: [
      {
        id: "client-a",
        shop_id: "shop-a",
        user_id: "user-a",
        auth_user_id: null,
        phone: "5511999990000",
        name: "Ana",
      },
      {
        id: "client-b",
        shop_id: "shop-b",
        user_id: "user-x",
        auth_user_id: null,
        phone: "5511999991111",
        name: "Bia",
      },
    ],
    professionals: [
      { id: "pro-a", shop_id: "shop-a", user_id: "user-b" },
      { id: "pro-b", shop_id: "shop-b", user_id: "user-y" },
    ],
    shops: [
      { id: "shop-a", name: "Loja A", timezone: "America/Sao_Paulo" },
      { id: "shop-b", name: "Loja B", timezone: "America/Sao_Paulo" },
    ],
    marketplace_shops: [{ id: "shop-a", slug: "loja-a" }],
    shop_members: [{ shop_id: "shop-a", user_id: "user-b", role: "professional" }],
    services: [],
    profiles: [],
    domain_events: [
      {
        id: "event-a",
        tenant_id: "shop-a",
        aggregate_id: "appointment-a",
        event_type: "APPOINTMENT_CREATED",
        version: 1,
        created_at: "2026-12-01T12:00:00Z",
        payload: {
          professional_id: "pro-a",
          client_id: "client-a",
          starts_at: "2099-01-10T12:00:00Z",
          ends_at: "2099-01-10T13:00:00Z",
          status: "confirmed",
        },
      },
    ],
  };
  ajuste(tabelas);
  const sb = makeSupabaseMock(tabelas, {
    gravar: true,
    ...extra,
    // quem já foi avisado e o anúncio à equipe: push-da-equipe.test.ts e tests/sql/avisos-uma-vez.sql
    rpc: {
      brizu_anunciar_horario: () => "agora",
      brizu_reservar_avisos: (a) => (a as { _contas: string[] })._contas,
      brizu_anotar_avisos: () => null,
      ...extra?.rpc,
    },
  });
  state.sb = Object.assign(sb, { channel: state.channel, removeChannel: state.removeChannel });
  return sb;
}
const destinatarios = () => state.push.mock.calls.map((c) => c[0]).sort();

beforeEach(() => {
  vi.clearAllMocks();
  state.send.mockResolvedValue("ok");
  state.channel.mockReturnValue({ send: state.send });
  state.removeChannel.mockResolvedValue("ok");
  state.sendText.mockResolvedValue({ status: "sent", id: "provider-id" });
  state.upsert.mockResolvedValue({ ok: true, eventId: "google-id" });
  state.remove.mockResolvedValue({ ok: true });
  state.push.mockResolvedValue({ configured: true, subscriptions: 1, sent: 1, failed: 0 });
  montar();
});

describe("outbox channel delivery acknowledgements", () => {
  const confirmar = async (ajuste: (t: Record<string, Record<string, unknown>[]>) => void) => {
    vi.stubEnv("PUBLIC_SITE_URL", "https://brizu.example.com");
    montar({}, (t) => {
      Object.assign(t.appointments[0]!, { service_id: "serv-a" });
      ajuste(t);
    });
    await deliver("whatsapp", {
      ...event,
      event_type: "APPOINTMENT_STATUS_CHANGED",
      payload: { ...event.payload, status: "confirmed", starts_at: "2099-01-10T12:00:00Z" },
    });
    vi.unstubAllEnvs();
    return String(state.sendText.mock.calls[0]?.[0]?.text);
  };

  it("confirmação feita pela equipe leva o link de agendar de novo", async () => {
    const texto = await confirmar(() => {});
    expect(texto).toContain("está confirmado para");
    expect(texto.split("\n")[1]).toBe(
      "Para marcar o mesmo de novo depois: https://brizu.example.com/agendar/loja-a?servico=serv-a&profissional=pro-a&via=whatsapp",
    );
  });

  it.each([
    ["APPOINTMENT_STATUS_CHANGED", "confirmed", "está confirmado para"],
    ["APPOINTMENT_STATUS_CHANGED", "canceled", "seu agendamento em Loja A para"],
    ["APPOINTMENT_RESCHEDULED", undefined, "foi remarcado para"],
  ])(
    "%s %s: a hora é a da loja, com o fuso escrito só fora do de Brasília",
    async (tipo, status, frase) => {
      const texto = async (fuso: string) => {
        montar({}, (t) => {
          t.shops![0]!.timezone = fuso;
        });
        state.sendText.mockClear();
        await deliver("whatsapp", {
          ...event,
          event_type: tipo,
          payload: { ...event.payload, status, starts_at: "2099-01-10T12:00:00Z" },
        });
        return String(state.sendText.mock.calls[0]?.[0]?.text);
      };
      expect(await texto("America/Manaus")).toContain(
        `${frase} 10/01/2099, 08:00 (horário de Manaus)`,
      );
      const brasilia = await texto("America/Sao_Paulo");
      expect(brasilia).toContain(`${frase} 10/01/2099, 09:00`);
      expect(brasilia).not.toContain("(horário");
    },
  );

  describe("horário que caiu porque o profissional saiu, com o valor pendente (003521)", () => {
    const caiu = {
      ...event,
      event_type: "APPOINTMENT_STATUS_CHANGED",
      payload: {
        ...event.payload,
        status: "canceled",
        starts_at: "2027-01-20T12:00:00Z",
        saida_da_equipe: true,
        devolucao_com_a_loja: true,
      },
    };
    const aviso = {
      usuario_id: "user-a",
      email_destino: "ana@teste.invalid" as string | null,
      nome: "Ana Prova",
      modos: { whatsapp: "padrao", push: "padrao", email: "nunca" },
    };
    beforeEach(() => {
      aviso.email_destino = "ana@teste.invalid";
    });
    const comTelefone = (phone: string | null) =>
      montar(
        {
          rpc: {
            brizu_aviso_do_atendimento: () => aviso,
          },
        } as Extra,
        (t) => {
          t.shops![0]!.phone = phone;
        },
      );
    const FALTA_DEVOLVER = "O estabelecimento precisa devolver o valor que você pagou.";

    it("WhatsApp ligado: diz quem devolve e o telefone, e nenhum e-mail sai", async () => {
      comTelefone("61900000000");
      await deliver("whatsapp", caiu);
      const texto = String(state.sendText.mock.calls[0]![0].text);
      expect(texto).toContain(`foi cancelado. ${FALTA_DEVOLVER} Fale com ele: (61) 90000-0000. `);
      expect(texto).toContain("responda esta mensagem");
      expect(state.email).not.toHaveBeenCalled();
    });

    it("estabelecimento sem telefone: a frase do contato sai", async () => {
      comTelefone(null);
      await deliver("whatsapp", caiu);
      const texto = String(state.sendText.mock.calls[0]![0].text);
      expect(texto).toContain(FALTA_DEVOLVER);
      expect(texto).not.toContain("Fale com ele");
    });

    it("cancelamento comum: nada sobre devolver", async () => {
      comTelefone("61900000000");
      await deliver("whatsapp", {
        ...caiu,
        payload: { ...caiu.payload, saida_da_equipe: undefined, devolucao_com_a_loja: undefined },
      });
      expect(String(state.sendText.mock.calls[0]![0].text)).not.toContain("devolver");
    });

    it("caiu pela saída sem valor pendente, e sem WhatsApp: o e-mail avisa só do cancelamento", async () => {
      comTelefone("61900000000");
      state.sendText.mockRejectedValue(
        new Error("whatsapp_evolution_delivery_failed:sem_instancia"),
      );
      state.email.mockResolvedValue({ ok: true });
      await deliver("whatsapp", {
        ...caiu,
        payload: { ...caiu.payload, devolucao_com_a_loja: false },
      });
      const carta = state.email.mock.calls[0]![0];
      expect(carta.text).toContain("foi cancelado.");
      expect(carta.text).not.toContain("devolver");
    });

    it("cancelamento comum sem WhatsApp: segue sem e-mail, e a fila tenta de novo", async () => {
      comTelefone(null);
      state.sendText.mockRejectedValue(
        new Error("whatsapp_evolution_delivery_failed:sem_instancia"),
      );
      const comum = {
        ...caiu.payload,
        saida_da_equipe: undefined,
        devolucao_com_a_loja: undefined,
      };
      await expect(deliver("whatsapp", { ...caiu, payload: comum })).rejects.toThrow(
        "sem_instancia",
      );
      expect(state.email).not.toHaveBeenCalled();
    });

    it("WhatsApp não ligado: vai por e-mail, sem pedir resposta, e a fila encerra", async () => {
      comTelefone("61900000000");
      state.sendText.mockRejectedValue(
        new Error("whatsapp_evolution_delivery_failed:sem_instancia"),
      );
      state.email.mockResolvedValue({ ok: true });
      await deliver("whatsapp", caiu);
      const carta = state.email.mock.calls[0]![0];
      expect(carta.to).toBe("ana@teste.invalid");
      expect(carta.text).toContain(`${FALTA_DEVOLVER} Fale com ele: (61) 90000-0000.`);
      expect(carta.text).not.toContain("responda esta mensagem");
    });

    it("nem WhatsApp nem e-mail: a fila tenta de novo", async () => {
      comTelefone(null);
      state.sendText.mockRejectedValue(
        new Error("whatsapp_evolution_delivery_failed:sem_instancia"),
      );
      state.email.mockResolvedValue({ ok: false });
      await expect(deliver("whatsapp", caiu)).rejects.toThrow("sem_instancia");
    });

    describe("cliente sem número que sirva", () => {
      const semNumero = (email_destino: string | null) => {
        comTelefone(null);
        state.sb!.tabelas.clients![0]!.phone = null;
        aviso.email_destino = email_destino;
      };

      it("recebe por e-mail; se o provedor recusar, a fila tenta de novo", async () => {
        semNumero("ana@teste.invalid");
        state.email.mockResolvedValueOnce({ ok: false }).mockResolvedValueOnce({ ok: true });
        await expect(deliver("whatsapp", caiu)).rejects.toThrow("cancelamento_email");
        await deliver("whatsapp", caiu);
        expect(state.email).toHaveBeenCalledTimes(2);
        expect(state.sendText).not.toHaveBeenCalled();
      });

      it("nem número nem e-mail: não há a quem avisar, e a fila encerra", async () => {
        semNumero(null);
        await deliver("whatsapp", caiu);
        expect(state.email).not.toHaveBeenCalled();
      });
    });

    it("desfecho incerto: pode ter chegado, então não avisa duas vezes", async () => {
      comTelefone(null);
      state.sendText.mockRejectedValue(new OutboxDeliveryUncertainError("incerto"));
      await expect(deliver("whatsapp", caiu)).rejects.toThrow(OutboxDeliveryUncertainError);
      expect(state.email).not.toHaveBeenCalled();
    });
  });

  it("cancelado por falta de pagamento conta no limite do número; cancelado pela equipe sempre sai", async () => {
    const cancelar = async (motivo: string | null, cabe: boolean) => {
      state.sendText.mockClear();
      montar({ rpc: { brizu_aviso_da_reserva_liberado: () => cabe } }, (t) => {
        t.appointments![0]!.cancellation_reason = motivo;
      });
      await deliver("whatsapp", {
        ...event,
        event_type: "APPOINTMENT_STATUS_CHANGED",
        payload: { ...event.payload, starts_at: "2026-12-30T15:00:00Z", status: "canceled" },
      });
      return state.sendText.mock.calls.length;
    };
    expect(await cancelar("pagamento_online_nao_concluido", false)).toBe(0);
    expect(await cancelar("pagamento_online_nao_concluido", true)).toBe(1);
    expect(await cancelar("Profissional doente", false)).toBe(1);
    expect(await cancelar(null, false)).toBe(1);
  });

  it("vários cancelados de uma vez: uma mensagem só, com todos os horários no relógio da loja", async () => {
    montar();
    state.sendText.mockClear();
    const horarios = ["2099-01-10T12:00:00Z", "2099-01-11T02:00:00Z"];
    const cancelar = (lista: string[]) =>
      deliver("whatsapp", {
        ...event,
        event_type: "APPOINTMENT_STATUS_CHANGED",
        payload: { ...event.payload, status: "canceled", starts_at: lista[0], horarios: lista },
      });
    await cancelar(horarios);
    expect(state.sendText).toHaveBeenCalledTimes(1);
    const texto = String(state.sendText.mock.calls[0]?.[0]?.text);
    expect(texto).toContain("• 10/01/2099, 09:00\n• 10/01/2099, 23:00");
    await cancelar(horarios.slice(0, 1));
    expect(String(state.sendText.mock.calls[1]?.[0]?.text)).toContain("seu agendamento em Loja A");
  });

  describe("vários cancelados de quem marcou para si e para outras pessoas", () => {
    const horarios = ["2099-01-10T12:00:00Z", "2099-01-10T13:00:00Z", "2099-01-10T14:00:00Z"];
    const ids = ["meu", "da-filha", "de-outra-loja"];
    const cancelar = async (
      horarios_ids: string[] | undefined,
      ficha: Record<string, unknown> = {},
      aConferir: string[] = [],
    ) => {
      montar({ rpc: { brizu_horarios_a_conferir: () => aConferir } }, (t) => {
        Object.assign(t.clients![0]!, ficha);
        t.appointments!.push(
          { id: "meu", shop_id: "shop-a", client_id: "client-a", atendido_nome: null },
          { id: "da-filha", shop_id: "shop-a", client_id: "client-a", atendido_nome: "Lia Souza" },
          { id: "de-outra-loja", shop_id: "shop-b", client_id: "client-b", atendido_nome: "Caio" },
        );
      });
      state.sendText.mockClear();
      await deliver("whatsapp", {
        ...event,
        event_type: "APPOINTMENT_STATUS_CHANGED",
        payload: {
          ...event.payload,
          status: "canceled",
          starts_at: horarios[0],
          horarios,
          horarios_ids,
        },
      });
      return String(state.sendText.mock.calls[0]?.[0]?.text);
    };

    it("cada horário diz de quem é, e nome de outra loja nunca entra", async () => {
      const texto = await cancelar(ids);
      expect(texto).toContain(
        "• 10/01/2099, 09:00\n• 10/01/2099, 10:00, de Lia\n• 10/01/2099, 11:00\n",
      );
      expect(texto).not.toContain("Caio");
    });

    it("ficha a conferir: nenhum nome", async () => {
      const texto = await cancelar(ids, { telefone_em_conciliacao: true });
      expect(texto).not.toContain("Lia");
    });

    it("horário que pode ser de quem usava o número antes: sem o nome dele", async () => {
      const texto = await cancelar(ids, {}, ["da-filha"]);
      expect(texto).toContain("• 10/01/2099, 10:00\n");
      expect(texto).not.toContain("Lia");
    });

    it("aviso enfileirado antes da 3691, sem os ids: sai com as datas", async () => {
      const texto = await cancelar(undefined);
      expect(texto).toContain("• 10/01/2099, 10:00\n");
      expect(texto).not.toContain("Lia");
    });
  });

  it.each(["confirmed", "canceled"])(
    "%s de ficha a conferir: a mensagem não leva o nome que um estranho digitou",
    async (status) => {
      montar({}, (t) => {
        t.clients![0]!.name = "Texto De Estranho";
        t.clients![0]!.telefone_em_conciliacao = true;
      });
      state.sendText.mockClear();
      await deliver("whatsapp", {
        ...event,
        event_type: "APPOINTMENT_STATUS_CHANGED",
        payload: { ...event.payload, starts_at: "2099-01-10T12:00:00Z", status },
      });
      const texto = String(state.sendText.mock.calls[0]?.[0]?.text);
      expect(texto).toContain("Loja A");
      expect(texto).not.toContain("Estranho");
    },
  );

  it("sem ler o fuso da loja: nada é enviado e a fila tenta de novo", async () => {
    montar({ erros: { "shops.select": { message: "unavailable" } } });
    await expect(
      deliver("whatsapp", {
        ...event,
        event_type: "APPOINTMENT_RESCHEDULED",
        payload: { ...event.payload, starts_at: "2099-01-10T12:00:00Z" },
      }),
    ).rejects.toThrow("whatsapp_shop_read_failed");
    expect(state.sendText).not.toHaveBeenCalled();
  });

  it("loja fora da vitrine: confirmação sai sem o link", async () => {
    const texto = await confirmar((t) => {
      t.marketplace_shops = [];
    });
    expect(texto).toContain("está confirmado");
    expect(texto).not.toContain("/agendar/");
  });

  it.each([
    ["agendamento de outra loja", "appointment-c"],
    ["agendamento que não existe", "appointment-z"],
  ])("confirmação sai sem o link quando é %s", async (_caso, id) => {
    vi.stubEnv("PUBLIC_SITE_URL", "https://brizu.example.com");
    montar({}, (t) => {
      for (const a of t.appointments) Object.assign(a, { service_id: "serv-a" });
    });
    await deliver("whatsapp", {
      ...event,
      event_type: "APPOINTMENT_STATUS_CHANGED",
      payload: { ...event.payload, appointment_id: id, status: "confirmed" },
    });
    vi.unstubAllEnvs();
    const texto = String(state.sendText.mock.calls[0]?.[0]?.text);
    expect(texto).toContain("está confirmado");
    expect(texto).not.toContain("/agendar/");
  });

  it("push do trigger (só o id do agendamento): avisa o cliente e o profissional DA LOJA", async () => {
    await deliver("push", {
      ...event,
      event_type: "APPOINTMENT_CREATED",
      payload: { appointment_id: "appointment-a" },
    });
    expect(destinatarios()).toEqual(["user-a", "user-b"]);
    expect(state.metric).toHaveBeenCalledWith("push", 2);
  });

  it("push de agendamento feito logado (agendado_por): avisa a conta de quem agendou, nunca a da ficha", async () => {
    // a ficha client-a é de user-a; quem agendou logado foi user-z (20261124002330)
    montar({}, (t) => {
      t.appointments[0].agendado_por = "user-z";
    });
    await deliver("push", {
      ...event,
      event_type: "APPOINTMENT_CREATED",
      payload: { appointment_id: "appointment-a" },
    });
    expect(destinatarios()).toEqual(["user-b", "user-z"]);
    // também quando o evento já traz o cliente no payload (o profissional vem
    // do agendamento)
    state.push.mockClear();
    await deliver("push");
    expect(destinatarios()).toEqual(["user-b", "user-z"]);
  });

  it("payload parcial: cada id ausente vem do agendamento da loja (cliente e profissional avisados)", async () => {
    // só o cliente no payload: o profissional vem do agendamento
    await deliver("push");
    expect(destinatarios()).toEqual(["user-a", "user-b"]);
    // só o profissional no payload: o cliente vem do agendamento
    state.push.mockClear();
    await deliver("push", {
      ...criado,
      payload: { appointment_id: "appointment-a", professional_id: "pro-a" },
    });
    expect(destinatarios()).toEqual(["user-a", "user-b"]);
  });

  it("push do trigger com agendamento de OUTRA loja: ninguém é avisado", async () => {
    await deliver("push", {
      ...event,
      event_type: "APPOINTMENT_CREATED",
      payload: { appointment_id: "appointment-b" },
    });
    expect(state.push).not.toHaveBeenCalled();
    // mesmo apontando para o cliente e o profissional DESTA loja
    await deliver("push", {
      ...event,
      event_type: "APPOINTMENT_CREATED",
      payload: { appointment_id: "appointment-c" },
    });
    expect(state.push).not.toHaveBeenCalled();
  });

  it.each(["appointment-inexistente", "appointment-b"])(
    "push sem agendamento conferido na loja (%s): os ids DESTA loja no payload não valem",
    async (appointmentId) => {
      await deliver("push", {
        ...event,
        payload: { appointment_id: appointmentId, client_id: "client-a", professional_id: "pro-a" },
      });
      expect(state.push).not.toHaveBeenCalled();
    },
  );

  it("push com cliente e profissional de outra loja no payload: só a equipe DESTA loja é avisada", async () => {
    await deliver("push", {
      ...criado,
      payload: { appointment_id: "appointment-a", client_id: "client-b", professional_id: "pro-b" },
    });
    expect(destinatarios()).toEqual(["user-b"]);
  });

  it("um aparelho recebeu e outro não se sabe: ninguém recebe de novo, e nada é contado como entregue", async () => {
    const anotar = vi.fn(() => null);
    montar({ rpc: { brizu_anotar_avisos: anotar } });
    state.push.mockRejectedValue(new OutboxDeliveryUncertainError("push_delivery_partial"));
    await deliver("push");
    expect(destinatarios()).toEqual(["user-a", "user-b"]);
    expect(anotar).toHaveBeenCalledWith({
      _evento: "event-a",
      _situacoes: { "user-a": "incerto", "user-b": "incerto" },
    });
    expect(state.metric).not.toHaveBeenCalled();
  });

  it("a falha de uma conta não tira o aviso das outras, e só ela volta para a fila", async () => {
    // o cliente tem duas contas: a 2ª falha antes de sair
    const anotar = vi.fn(() => null);
    montar({ rpc: { brizu_anotar_avisos: anotar } }, (t) => {
      t.clients[0].auth_user_id = "user-c";
    });
    state.push.mockImplementation(async (conta: string) => {
      if (conta === "user-c") throw new Error("push_subscriptions_read_failed");
      return { configured: true, subscriptions: 1, sent: 1, failed: 0 };
    });
    await expect(deliver("push")).rejects.toThrow("push_subscriptions_read_failed");
    expect(destinatarios()).toEqual(["user-a", "user-b", "user-c"]);
    expect(anotar).toHaveBeenCalledWith({
      _evento: "event-a",
      _situacoes: { "user-a": "enviado", "user-b": "enviado", "user-c": "falhou" },
    });
    expect(state.metric).toHaveBeenCalledWith("push", 2);
  });

  it.each(["error", "timed out"])(
    "rejects realtime %s without reporting delivery and cleans the channel",
    async (result) => {
      state.send.mockResolvedValue(result);
      await expect(deliver("realtime")).rejects.toThrow("realtime_delivery_failed");
      expect(state.log).not.toHaveBeenCalledWith("realtime_dispatched", expect.anything());
      expect(state.removeChannel).toHaveBeenCalledOnce();
    },
  );

  it("does not convert cleanup failure after realtime success into a resend", async () => {
    state.removeChannel.mockRejectedValue(new Error("cleanup"));
    await expect(deliver("realtime")).resolves.toBeUndefined();
    expect(state.log).toHaveBeenCalledWith("realtime_dispatched", expect.anything());
  });

  it("propagates WhatsApp client read failure before sending", async () => {
    montar({ erros: { "clients.select": { message: "database unavailable" } } });
    await expect(deliver("whatsapp")).rejects.toThrow("whatsapp_client_read_failed");
    expect(state.sendText).not.toHaveBeenCalled();
  });

  it("requires a sent receipt and disables nested WhatsApp retries", async () => {
    state.sendText.mockResolvedValue({});
    await expect(deliver("whatsapp")).rejects.toBeInstanceOf(OutboxDeliveryUncertainError);
    // o telefone é o do cliente DA LOJA do evento
    expect(state.sendText).toHaveBeenCalledWith(
      expect.objectContaining({
        shopId: "shop-a",
        to: "5511999990000",
        deliveryRetries: 0,
        externalId: "event-a",
      }),
    );
    expect(state.log).not.toHaveBeenCalledWith("whatsapp_notification_sent", expect.anything());
  });

  it("campanha no canal whatsapp: vai ao consumidor de campanha, nunca ao envio comum", async () => {
    // sem modelo de texto, o caminho comum daria o evento como entregue sem envio
    const campanha = {
      ...event,
      event_type: "WHATSAPP_CAMPAIGN_RECIPIENT_REQUESTED",
      aggregate_id: "recipient-a",
      claim_token: "claim-a",
      payload: {
        shop_id: "shop-a",
        campaign_id: "camp-a",
        recipient_id: "recipient-a",
        client_id: "client-a",
      },
    };
    await deliver("whatsapp", campanha);
    expect(state.campanha).toHaveBeenCalledExactlyOnceWith(campanha);
    expect(state.sendText).not.toHaveBeenCalled();
  });

  it("WhatsApp para cliente de outra loja (mesmo id no payload): não envia", async () => {
    await deliver("whatsapp", { ...event, payload: { ...event.payload, client_id: "client-b" } });
    expect(state.sendText).not.toHaveBeenCalled();
  });

  it.each(["google_sync", "push", "whatsapp"])(
    "rejects cross-shop payload before %s effects",
    async (channel) => {
      await expect(
        deliver(channel, { ...event, payload: { ...event.payload, shop_id: "shop-b" } }),
      ).rejects.toThrow("outbox_shop_scope_mismatch");
      expect(state.sb!.chamadas).toEqual([]);
      expect(state.sendText).not.toHaveBeenCalled();
      expect(state.upsert).not.toHaveBeenCalled();
    },
  );

  it.each(["appointments", "clients", "professionals"])(
    "propagates push %s lookup failure instead of declaring no recipients",
    async (table) => {
      montar({ erros: { [`${table}.select`]: { message: "unavailable" } } });
      await expect(
        deliver("push", { ...criado, payload: { ...event.payload, professional_id: "pro-a" } }),
      ).rejects.toThrow(/^push_.*_read_failed$/);
      expect(state.push).not.toHaveBeenCalled();
      expect(state.metric).not.toHaveBeenCalled();
    },
  );

  it.each(["APPOINTMENT_CREATED", "APPOINTMENT_CANCELLED"])(
    "keeps Google %s uncertain when sync status persistence fails",
    async (eventType) => {
      montar({ erros: { "appointments.update": { message: "unavailable" } } });
      await expect(
        deliver("google_sync", { ...event, event_type: eventType }),
      ).rejects.toBeInstanceOf(OutboxDeliveryUncertainError);
      expect(state.metric).not.toHaveBeenCalled();
    },
  );

  it("Google: recibo que não acha o agendamento DA LOJA fica incerto (não é sucesso)", async () => {
    montar({}, (t) => {
      t.appointments[0].shop_id = "shop-b"; // o agendamento existe, mas é de outra loja
    });
    await expect(
      deliver("google_sync", { ...event, event_type: "APPOINTMENT_CREATED" }),
    ).rejects.toBeInstanceOf(OutboxDeliveryUncertainError);
    // o Google recebe a loja DO EVENTO: upsertEventForAppointment filtra o
    // agendamento por ela (src/lib/google/google-calendar.server.ts), então o de outra
    // loja não é sincronizado — a fronteira é o shopId passado adiante
    expect(state.upsert).toHaveBeenCalledWith("appointment-a", "shop-a");
    expect(state.upsert.mock.calls.every((c) => c[1] === "shop-a")).toBe(true);
    expect(state.metric).not.toHaveBeenCalled();
    expect(state.sb!.tabelas.appointments![0]!.sync_status).toBeNull();
  });

  it("reports Google success only after scoped persistence", async () => {
    await deliver("google_sync", { ...event, event_type: "APPOINTMENT_CREATED" });
    expect(state.upsert).toHaveBeenCalledWith("appointment-a", "shop-a");
    expect(state.metric).toHaveBeenCalledWith("g-success", 1);
    const [a, b] = state.sb!.tabelas.appointments!;
    expect(a).toMatchObject({ id: "appointment-a", sync_status: "synced" });
    expect(a!.last_synced_at).toEqual(expect.any(String));
    expect(b!.sync_status).toBeNull();
  });

  it("does not count unsupported Google events as synchronization success", async () => {
    await deliver("google_sync", { ...event, event_type: "PAYMENT_CONFIRMED" });
    expect(state.metric).not.toHaveBeenCalled();
    expect(state.upsert).not.toHaveBeenCalled();
    expect(state.sb!.chamadas).toEqual([]);
  });

  it.each([
    ["sem cliente", { professional_id: "prof-a" }],
    ["sem profissional", { client_id: "client-a" }],
    ["cliente diferente do agregado", { client_id: "client-b", professional_id: "prof-a" }],
    ["payload nulo", null],
    ["payload que não é objeto", "texto"],
    ["profissional que não é texto", { client_id: "client-a", professional_id: { id: 1 } }],
  ])(
    "contatos do Google: pedido inválido (%s) falha na fila, sem sincronizar",
    async (_nome, payload) => {
      await expect(
        deliver("google_contacts", {
          ...event,
          aggregate_id: "client-a",
          // nulo e texto: o banco aceita qualquer jsonb no payload
          payload: payload as unknown as Record<string, unknown>,
        }),
      ).rejects.toThrow("google_contacts_payload_invalido");
      expect(state.contatos).not.toHaveBeenCalled();
    },
  );

  it("contatos do Google: pedido coerente sincroniza com a loja do evento", async () => {
    state.contatos.mockResolvedValueOnce("ignorado");
    await deliver("google_contacts", {
      ...event,
      aggregate_id: "client-a",
      payload: { client_id: "client-a", professional_id: "prof-a" },
    });
    expect(state.contatos).toHaveBeenCalledWith("client-a", "prof-a", "shop-a");
  });
});

describe("R61: a confirmação e o cancelamento pela equipe dizem de quem é o horário", () => {
  const enviar = async (status: string, atendido: string | null, aConferir: string[] = []) => {
    montar(
      { rpc: { brizu_horarios_a_conferir: () => ({ data: aConferir, error: null }) } },
      (t) => {
        Object.assign(t.appointments[0]!, { atendido_nome: atendido });
      },
    );
    await deliver("whatsapp", {
      ...event,
      event_type: "APPOINTMENT_STATUS_CHANGED",
      payload: { ...event.payload, status, starts_at: "2099-01-10T12:00:00Z" },
    });
    return String(state.sendText.mock.calls.at(-1)?.[0]?.text);
  };

  it("confirmação do filho: 'O horário de Pedro', só o primeiro nome", async () => {
    const texto = await enviar("confirmed", "Pedro Henrique");
    expect(texto).toContain("Olá Ana! O horário de Pedro em Loja A está confirmado");
    expect(texto).not.toContain("Henrique");
  });

  it("cancelamento do filho: 'o agendamento de Pedro'", async () => {
    expect(await enviar("canceled", "Pedro")).toContain(
      "Olá Ana, o agendamento de Pedro em Loja A",
    );
  });

  it("horário da própria ficha: igual a antes", async () => {
    expect(await enviar("confirmed", null)).toContain("Olá Ana! Seu horário em Loja A");
  });

  it("horário a conferir (número trocado): nem o nome da ficha nem o do atendido", async () => {
    const texto = await enviar("confirmed", "Pedro", ["appointment-a"]);
    expect(texto).toContain("Olá! Seu horário em Loja A");
    expect(texto).not.toContain("Ana");
    expect(texto).not.toContain("Pedro");
  });

  it("sem ler o horário: nada é enviado e a fila tenta de novo", async () => {
    montar({
      erros: { "appointments.select": { message: "unavailable" } },
      rpc: { brizu_horarios_a_conferir: () => ({ data: [], error: null }) },
    });
    await expect(
      deliver("whatsapp", {
        ...event,
        event_type: "APPOINTMENT_STATUS_CHANGED",
        payload: { ...event.payload, status: "confirmed", starts_at: "2099-01-10T12:00:00Z" },
      }),
    ).rejects.toThrow("whatsapp_appointment_read_failed");
    expect(state.sendText).not.toHaveBeenCalled();
  });

  it("status que não avisa não lê o horário: a falha na leitura não segura a fila", async () => {
    montar({
      erros: { "appointments.select": { message: "unavailable" } },
      rpc: { brizu_horarios_a_conferir: () => ({ data: [], error: null }) },
    });
    // sem lançar: a fila não tenta de novo
    await deliver("whatsapp", {
      ...event,
      event_type: "APPOINTMENT_STATUS_CHANGED",
      payload: { ...event.payload, status: "completed", starts_at: "2099-01-10T12:00:00Z" },
    });
    expect(state.sendText).not.toHaveBeenCalled();
  });
});
