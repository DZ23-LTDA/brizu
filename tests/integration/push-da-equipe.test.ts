import { beforeEach, describe, expect, it, vi } from "vitest";

import { OutboxEstacionarError } from "@/lib/realtime/adiar-entrega.server";
import { OutboxDeliveryUncertainError } from "@/lib/realtime/delivery-uncertain.server";
import { makeSupabaseMock } from "../setup/supabase-mock";

/*
 * Aviso de agendamento à equipe, pela fila (1.271): quem recebe, com que texto e quem fica de
 * fora. O processador do canal push é o real; só o envio ao aparelho é simulado.
 */
type Linha = Record<string, unknown>;
type Evento = {
  id: string;
  tenant_id: string;
  event_id: string;
  event_type: string;
  aggregate_id: string;
  payload: Linha;
};
const m = vi.hoisted(() => ({
  sb: null as null | ReturnType<typeof import("../setup/supabase-mock").makeSupabaseMock>,
  canais: new Map<string, (e: Evento) => Promise<void>>(),
  push: vi.fn(),
}));
vi.mock("@/lib/realtime/outbox-consumer.server", () => ({
  registerChannelHandler: (canal: string, h: (e: Evento) => Promise<void>) =>
    m.canais.set(canal, h),
}));
vi.mock("@/integrations/supabase/client.server", () => ({
  get supabaseAdmin() {
    return m.sb;
  },
}));
vi.mock("@/lib/infra/push.server", () => ({
  sendPushToUser: m.push,
  isPushConfigured: () => true,
}));
await import("@/lib/realtime/channel-handlers.server");
const { avisarChegadaDoCliente } = await import("@/lib/infra/push-da-equipe.server");

const LOJA = "11111111-1111-4111-8111-111111111111";
const HORARIO = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const AS_10 = "2027-01-10T13:00:00+00:00";
const AS_11 = "2027-01-10T14:00:00+00:00";
const AS_15 = "2027-01-10T18:00:00+00:00";

const noHorario = (inicio: string, extra: Linha = {}) => ({
  professional_id: "ficha-ana",
  service_id: "corte",
  client_id: "cliente",
  starts_at: inicio,
  ends_at: new Date(Date.parse(inicio) + 3_600_000).toISOString(),
  status: "confirmed",
  ...extra,
});

/** a hora em que cada versão foi gravada: dez minutos entre uma e outra */
const gravadoEm = (versao: number) => new Date(Date.UTC(2027, 0, 5, 12, versao * 10)).toISOString();
let eventos: Linha[];
let historico: Linha[];
let tabelas: Record<string, Linha[]>;

function acontece(tipo: string, payload: Linha): string {
  const version = eventos.length + 1;
  eventos.push({
    id: `ev-${version}`,
    tenant_id: LOJA,
    aggregate_id: HORARIO,
    event_type: tipo,
    version,
    created_at: gravadoEm(version),
    payload: { ...payload, version },
  });
  return `ev-${version}`;
}
/** a linha que as funções do banco gravam logo depois, na mesma transação */
function feitoPor(quem: string | null, evento: string, extra: Linha = {}) {
  historico.push({
    appointment_id: HORARIO,
    shop_id: LOJA,
    evento,
    para: "confirmed",
    feito_por: quem,
    detalhes: {},
    criado_em: new Date(Date.parse(gravadoEm(eventos.length)) + 40).toISOString(),
    ...extra,
  });
}
async function processa(id: string) {
  m.push.mockClear();
  const e = eventos.find((x) => x.id === id)!;
  m.sb = makeSupabaseMock(
    { ...tabelas, domain_events: eventos, appointment_status_history: historico },
    { gravar: true },
  );
  await m.canais.get("push")!({
    id: `fila-${id}`,
    tenant_id: LOJA,
    event_id: id,
    event_type: String(e.event_type),
    aggregate_id: HORARIO,
    payload: { appointment_id: HORARIO, event_type: e.event_type },
  });
}
const recebidos = () =>
  Object.fromEntries(m.push.mock.calls.map(([quem, aviso]) => [quem, aviso.title]).sort());
const GESTAO_E_RECEPCAO = ["dona", "gerente", "recepcao", "socia"];
const todos = (titulo: string, quem: string[]) => Object.fromEntries(quem.map((q) => [q, titulo]));

beforeEach(() => {
  eventos = [];
  historico = [];
  m.push.mockReset().mockResolvedValue({ configured: true, subscriptions: 1, sent: 1, failed: 0 });
  tabelas = {
    shops: [{ id: LOJA, owner_id: "dona", timezone: "America/Manaus" }],
    shop_members: [
      ["dona", "owner"],
      ["socia", "owner"],
      ["gerente", "manager"],
      ["recepcao", "reception"],
      ["ana", "professional"],
      ["bia", "professional"],
      ["caio", "professional"],
    ].map(([user_id, role]) => ({ shop_id: LOJA, user_id, role })),
    professionals: ["ana", "bia", "caio", "saiu", "gerente"].map((q) => ({
      id: `ficha-${q}`,
      shop_id: LOJA,
      user_id: q,
    })),
    clients: [
      {
        id: "cliente",
        shop_id: LOJA,
        user_id: "conta-do-cliente",
        auth_user_id: null,
        name: "Eva",
      },
    ],
    services: [{ id: "corte", shop_id: LOJA, name: "Corte" }],
    profiles: [],
    customer_payments: [],
    appointments: [
      {
        id: HORARIO,
        shop_id: LOJA,
        client_id: "cliente",
        professional_id: "ficha-ana",
        service_id: "corte",
        starts_at: AS_10,
        agendado_por: null,
        payment_hold_until: null,
        status: "confirmed",
        cancellation_reason: null,
        created_at: gravadoEm(1),
      },
    ],
  };
});

describe("quem recebe", () => {
  it("agendamento novo: gestão, recepção e a profissional do horário; a outra profissional não", async () => {
    await processa(acontece("APPOINTMENT_CREATED", noHorario(AS_10)));
    expect(recebidos()).toEqual({
      ...todos("Novo agendamento", ["ana", ...GESTAO_E_RECEPCAO]),
      "conta-do-cliente": "Agendamento confirmado",
    });
  });

  it("o texto da equipe traz cliente, serviço e a hora do estabelecimento, e abre o horário na agenda", async () => {
    await processa(acontece("APPOINTMENT_CREATED", noHorario(AS_10)));
    const daRecepcao = m.push.mock.calls.find(([q]) => q === "recepcao")!;
    expect(daRecepcao[1]).toMatchObject({
      body: expect.stringMatching(/^Eva, Corte, 10\/01\/2027,? 09:00/),
      url: `/escolher-contexto?loja=${LOJA}&tela=${encodeURIComponent(
        `agenda?aviso=${HORARIO}_${Date.parse(AS_10) / 1000}`,
      )}`,
    });
    // só os aparelhos desta loja (e os sem loja)
    expect(daRecepcao[2]).toBe(LOJA);
    const doCliente = m.push.mock.calls.find(([q]) => q === "conta-do-cliente")!;
    expect(doCliente[1]).toMatchObject({ title: "Agendamento confirmado", url: "/app" });
    expect(doCliente[1].body).toBeUndefined();
  });

  it("remarcado e cancelado: os mesmos, cada um com o seu título", async () => {
    acontece("APPOINTMENT_CREATED", noHorario(AS_10));
    const mudou = acontece("APPOINTMENT_UPDATED", noHorario(AS_15));
    const caiu = acontece("APPOINTMENT_STATUS_CHANGED", noHorario(AS_15, { status: "canceled" }));
    await processa(mudou);
    expect(recebidos()).toEqual({
      ...todos("Agendamento remarcado", ["ana", ...GESTAO_E_RECEPCAO]),
      "conta-do-cliente": "Agendamento atualizado",
    });
    await processa(caiu);
    expect(recebidos()).toMatchObject(
      todos("Agendamento cancelado", ["ana", ...GESTAO_E_RECEPCAO]),
    );
  });

  it("quem é gestão e atende recebe um aviso só", async () => {
    await processa(
      acontece("APPOINTMENT_CREATED", noHorario(AS_10, { professional_id: "ficha-gerente" })),
    );
    expect(m.push.mock.calls.filter(([q]) => q === "gerente")).toHaveLength(1);
  });

  it("ex-membro não recebe, nem com a ficha de profissional ainda ligada à conta", async () => {
    await processa(
      acontece("APPOINTMENT_CREATED", noHorario(AS_10, { professional_id: "ficha-saiu" })),
    );
    expect(Object.keys(recebidos())).not.toContain("saiu");
  });

  it("quem é cliente e equipe no mesmo horário recebe só o da equipe", async () => {
    tabelas.clients![0]!.user_id = "recepcao";
    await processa(acontece("APPOINTMENT_CREATED", noHorario(AS_10)));
    expect(m.push.mock.calls.filter(([q]) => q === "recepcao")).toHaveLength(1);
    expect(recebidos().recepcao).toBe("Novo agendamento");
  });

  it("quem desligou os avisos de agendamento nas Preferências não recebe", async () => {
    tabelas.profiles = [
      { id: "dona", notification_preferences: { notifyAppointment: false } },
      { id: "socia", notification_preferences: { notifyReview: false } },
    ];
    await processa(acontece("APPOINTMENT_CREATED", noHorario(AS_10)));
    expect(Object.keys(recebidos())).not.toContain("dona");
    expect(Object.keys(recebidos())).toContain("socia");
  });

  it("evento de outro estabelecimento não avisa ninguém da equipe", async () => {
    const id = acontece("APPOINTMENT_CREATED", noHorario(AS_10));
    eventos[0]!.tenant_id = "22222222-2222-4222-8222-222222222222";
    await processa(id);
    expect(recebidos()).toEqual({ "conta-do-cliente": "Agendamento confirmado" });
  });
});

describe("o que não vira aviso para a equipe", () => {
  it.each([
    ["só o preço ou a observação", "APPOINTMENT_UPDATED", {}],
    ["a ficha do cliente juntada com outra", "APPOINTMENT_UPDATED", { client_id: "outra-ficha" }],
    ["só o serviço", "APPOINTMENT_UPDATED", { service_id: "barba" }],
    ["conclusão", "APPOINTMENT_STATUS_CHANGED", { status: "completed" }],
    ["falta", "APPOINTMENT_STATUS_CHANGED", { status: "no_show" }],
  ])("%s", async (_, tipo, extra) => {
    acontece("APPOINTMENT_CREATED", noHorario(AS_10));
    await processa(acontece(tipo, noHorario(AS_10, extra)));
    expect(Object.keys(recebidos())).toEqual(["conta-do-cliente"]);
  });
});

describe("reserva do site que espera o pagamento", () => {
  const pendente = noHorario(AS_10, { status: "pending" });
  const RESERVADO_ATE = "2099-01-01T00:00:00Z";
  /** a rodada de cobrança: a da reserva nasce junto com o agendamento */
  const cobrado = (created_at: string) => {
    tabelas.customer_payments = [
      {
        id: "pg-1",
        appointment_id: HORARIO,
        shop_id: LOJA,
        idempotency_key: `agendamento:${HORARIO}:1`,
        created_at,
      },
    ];
  };
  const JUNTO = new Date(Date.parse(gravadoEm(1)) + 2_000).toISOString();

  it("não avisa ao reservar; avisa como novo quando o pagamento confirma", async () => {
    tabelas.appointments![0]!.payment_hold_until = RESERVADO_ATE;
    cobrado(JUNTO);
    await processa(acontece("APPOINTMENT_CREATED", pendente));
    expect(Object.keys(recebidos())).toEqual(["conta-do-cliente"]);
    // confirmou: o banco limpa a reserva, e a rodada de cobrança fica
    tabelas.appointments![0]!.payment_hold_until = null;
    await processa(acontece("APPOINTMENT_STATUS_CHANGED", noHorario(AS_10)));
    expect(recebidos()).toMatchObject(todos("Novo agendamento", ["ana", ...GESTAO_E_RECEPCAO]));
    // a fila atrasada: o "criado" processado depois da confirmação não avisa em dobro
    await processa("ev-1");
    expect(Object.keys(recebidos())).toEqual(["conta-do-cliente"]);
  });

  it("caiu sem pagar: a equipe, que não foi avisada da reserva, não recebe cancelamento", async () => {
    cobrado(JUNTO);
    acontece("APPOINTMENT_CREATED", pendente);
    await processa(
      acontece("APPOINTMENT_STATUS_CHANGED", noHorario(AS_10, { status: "canceled" })),
    );
    expect(Object.keys(recebidos())).toEqual(["conta-do-cliente"]);
  });

  it("a cobrança ainda está sendo criada: espera um pouco, sem gastar tentativa nem avisar", async () => {
    Object.assign(tabelas.appointments![0]!, {
      status: "pending",
      payment_hold_until: RESERVADO_ATE,
    });
    const id = acontece("APPOINTMENT_CREATED", pendente);
    await expect(processa(id)).rejects.toBeInstanceOf(OutboxEstacionarError);
    expect(m.push).not.toHaveBeenCalled();
    // não deu para cobrar: a reserva foi solta e o horário vale como qualquer outro
    tabelas.appointments![0]!.payment_hold_until = null;
    await processa(id);
    expect(recebidos().dona).toBe("Novo agendamento");
  });

  it("venceu e a varredura ainda não passou: espera; caiu sem cobrança: nem 'novo' nem 'cancelado'", async () => {
    const criado = acontece("APPOINTMENT_CREATED", pendente);
    const venceuAgora = new Date(Date.now() - 30_000).toISOString();
    Object.assign(tabelas.appointments![0]!, {
      status: "pending",
      created_at: new Date(Date.now() - 34 * 60_000).toISOString(),
      payment_hold_until: venceuAgora,
    });
    await expect(processa(criado)).rejects.toBeInstanceOf(OutboxEstacionarError);
    // o banco libera a reserva vencida com este motivo
    Object.assign(tabelas.appointments![0]!, {
      status: "canceled",
      payment_hold_until: null,
      cancellation_reason: "pagamento_online_nao_concluido",
    });
    await processa(criado);
    expect(Object.keys(recebidos())).toEqual(["conta-do-cliente"]);
    await processa(
      acontece("APPOINTMENT_STATUS_CHANGED", noHorario(AS_10, { status: "canceled" })),
    );
    expect(Object.keys(recebidos())).toEqual(["conta-do-cliente"]);
  });

  it("a varredura parou: uma hora depois do prazo o horário ocupado é anunciado", async () => {
    const id = acontece("APPOINTMENT_CREATED", pendente);
    Object.assign(tabelas.appointments![0]!, {
      status: "pending",
      payment_hold_until: "2020-01-01T00:33:00Z",
    });
    await processa(id);
    expect(recebidos().dona).toBe("Novo agendamento");
  });

  it("link de pagamento mandado depois: a equipe já sabia do horário, e fica sabendo que caiu", async () => {
    cobrado(gravadoEm(4));
    await processa(acontece("APPOINTMENT_CREATED", pendente));
    expect(recebidos().dona).toBe("Novo agendamento");
    await processa(
      acontece("APPOINTMENT_STATUS_CHANGED", noHorario(AS_10, { status: "canceled" })),
    );
    expect(recebidos().dona).toBe("Agendamento cancelado");
  });

  it("pendente sem pagamento online avisa ao criar, e a confirmação não avisa de novo", async () => {
    await processa(acontece("APPOINTMENT_CREATED", pendente));
    expect(recebidos()).toMatchObject(todos("Novo agendamento", ["ana", ...GESTAO_E_RECEPCAO]));
    await processa(acontece("APPOINTMENT_STATUS_CHANGED", noHorario(AS_10)));
    expect(Object.keys(recebidos())).toEqual(["conta-do-cliente"]);
  });
});

describe("quem fez não recebe o próprio aviso", () => {
  const de = noHorario(AS_10);
  const para = noHorario(AS_15);

  it("a recepção remarca: a dona recebe, ela não", async () => {
    acontece("APPOINTMENT_CREATED", de);
    const id = acontece("APPOINTMENT_UPDATED", para);
    feitoPor("recepcao", "horario", { detalhes: { de, para } });
    await processa(id);
    expect(Object.keys(recebidos())).not.toContain("recepcao");
    expect(recebidos().dona).toBe("Agendamento remarcado");
  });

  it("a gerente cancela: só ela fica de fora", async () => {
    acontece("APPOINTMENT_CREATED", de);
    const id = acontece("APPOINTMENT_STATUS_CHANGED", { ...de, status: "canceled" });
    feitoPor("gerente", "status", { para: "canceled" });
    await processa(id);
    expect(Object.keys(recebidos()).sort()).toEqual(
      ["ana", "conta-do-cliente", "dona", "recepcao", "socia"].sort(),
    );
  });

  it("a mudança de outra hora, feita por outra pessoa, não conta como autoria", async () => {
    acontece("APPOINTMENT_CREATED", de);
    const semAutor = acontece("APPOINTMENT_UPDATED", para);
    acontece("APPOINTMENT_UPDATED", de);
    acontece("APPOINTMENT_UPDATED", para);
    feitoPor("recepcao", "horario", { detalhes: { de, para } });
    await processa(semAutor);
    expect(Object.keys(recebidos())).toContain("recepcao");
  });

  it("a mesma remarcação feita duas vezes no mesmo minuto: vale quem fez a que está sendo tratada", async () => {
    const as = (s: number) => new Date(Date.UTC(2027, 0, 5, 12, 0, s)).toISOString();
    const vezes = [
      ["gerente", de, para],
      ["dona", para, de],
      ["recepcao", de, para],
    ] as const;
    acontece("APPOINTMENT_CREATED", de);
    let ultima = "";
    vezes.forEach(([quem, antes, depois], i) => {
      ultima = acontece("APPOINTMENT_UPDATED", depois);
      eventos.at(-1)!.created_at = as(10 * i + 10);
      feitoPor(quem, "horario", {
        detalhes: { de: antes, para: depois },
        criado_em: as(10 * i + 11),
      });
    });
    await processa(ultima);
    expect(Object.keys(recebidos())).not.toContain("recepcao");
    expect(Object.keys(recebidos())).toEqual(expect.arrayContaining(["gerente", "dona"]));
  });

  it("autor desconhecido: todos recebem", async () => {
    acontece("APPOINTMENT_CREATED", de);
    const id = acontece("APPOINTMENT_UPDATED", para);
    feitoPor(null, "horario", { detalhes: { de, para } });
    await processa(id);
    expect(Object.keys(recebidos())).toEqual(expect.arrayContaining(GESTAO_E_RECEPCAO));
  });

  it("alguém da equipe agenda para si pelo site: recebe só o texto de cliente", async () => {
    tabelas.appointments![0]!.agendado_por = "socia";
    await processa(acontece("APPOINTMENT_CREATED", de));
    expect(m.push.mock.calls.filter(([q]) => q === "socia")).toHaveLength(1);
    expect(recebidos().socia).toBe("Agendamento confirmado");
  });
});

describe("troca de profissional", () => {
  it("quem ganhou recebe 'novo'; quem perdeu sabe que passou, com a hora que era dele", async () => {
    acontece("APPOINTMENT_CREATED", noHorario(AS_10));
    await processa(
      acontece("APPOINTMENT_UPDATED", noHorario(AS_15, { professional_id: "ficha-bia" })),
    );
    expect(recebidos()).toEqual({
      ana: "Horário passou para outro profissional",
      bia: "Novo agendamento",
      ...todos("Agendamento remarcado", GESTAO_E_RECEPCAO),
      "conta-do-cliente": "Agendamento atualizado",
    });
    const daAna = m.push.mock.calls.find(([q]) => q === "ana")![1];
    expect(daAna.body).toContain("09:00");
    expect(JSON.stringify(daAna)).not.toMatch(/bia/i);
  });

  it("mesma hora, só o profissional mudou: a gestão lê a troca, não 'remarcado'", async () => {
    acontece("APPOINTMENT_CREATED", noHorario(AS_10));
    await processa(
      acontece("APPOINTMENT_UPDATED", noHorario(AS_10, { professional_id: "ficha-bia" })),
    );
    expect(recebidos()).toMatchObject(
      todos("Horário passou para outro profissional", GESTAO_E_RECEPCAO),
    );
  });

  it("duas trocas seguidas com a fila atrasada: cada aviso olha o evento anterior ao dele", async () => {
    acontece("APPOINTMENT_CREATED", noHorario(AS_10));
    const paraBia = acontece(
      "APPOINTMENT_UPDATED",
      noHorario(AS_11, { professional_id: "ficha-bia" }),
    );
    const paraCaio = acontece(
      "APPOINTMENT_UPDATED",
      noHorario(AS_15, { professional_id: "ficha-caio" }),
    );
    // o horário já está no estado final quando a fila anda, e fora de ordem
    Object.assign(tabelas.appointments![0]!, { professional_id: "ficha-caio", starts_at: AS_15 });
    await processa(paraCaio);
    expect(recebidos()).toMatchObject({
      bia: "Horário passou para outro profissional",
      caio: "Novo agendamento",
    });
    expect(Object.keys(recebidos())).not.toContain("ana");
    await processa(paraBia);
    expect(recebidos()).toMatchObject({
      ana: "Horário passou para outro profissional",
      bia: "Novo agendamento",
    });
    expect(Object.keys(recebidos())).not.toContain("caio");
  });

  it("o antigo já saiu da equipe: não recebe", async () => {
    acontece("APPOINTMENT_CREATED", noHorario(AS_10, { professional_id: "ficha-saiu" }));
    await processa(acontece("APPOINTMENT_UPDATED", noHorario(AS_10)));
    expect(Object.keys(recebidos())).not.toContain("saiu");
    expect(recebidos().ana).toBe("Novo agendamento");
  });
});

it("série da tela Repetir: um aviso só, e não a quem repetiu", async () => {
  acontece("APPOINTMENT_CREATED", noHorario(AS_10));
  const id = acontece("APPOINTMENT_SERIES_CREATED", { criadas: 4 });
  feitoPor("recepcao", "recorrencia");
  await processa(id);
  expect(recebidos()).toEqual({
    ...todos("Novos agendamentos em série", ["ana", "dona", "gerente", "socia"]),
    "conta-do-cliente": "Seus horários foram confirmados",
  });
});

describe("repetição da fila", () => {
  const falhaPara = (quem: string, erro: Error) =>
    m.push.mockImplementation(async (q: string) => {
      if (q === quem) throw erro;
      return { configured: true, subscriptions: 1, sent: 1, failed: 0 };
    });

  it("falhou só para uma pessoa: as outras recebem, e o evento não volta para a fila", async () => {
    falhaPara("dona", new OutboxDeliveryUncertainError("push_delivery_partial_or_unknown"));
    const id = acontece("APPOINTMENT_CREATED", noHorario(AS_10));
    // incerto = o consumidor não reenvia: ninguém recebe duas vezes
    await expect(processa(id)).rejects.toBeInstanceOf(OutboxDeliveryUncertainError);
    expect(m.push.mock.calls.map(([q]) => q).sort()).toEqual(
      ["ana", "conta-do-cliente", ...GESTAO_E_RECEPCAO].sort(),
    );
  });

  it("falhou antes de sair só para uma pessoa: tenta de novo só para ela", async () => {
    let falhas = 0;
    m.push.mockImplementation(async (q: string) => {
      if (q === "ana" && falhas++ === 0) throw new Error("push_subscriptions_read_failed");
      return { configured: true, subscriptions: 1, sent: 1, failed: 0 };
    });
    await processa(acontece("APPOINTMENT_CREATED", noHorario(AS_10)));
    const vezes = (quem: string) => m.push.mock.calls.filter(([q]) => q === quem).length;
    expect(vezes("ana")).toBe(2);
    expect(["conta-do-cliente", ...GESTAO_E_RECEPCAO].map(vezes)).toEqual([1, 1, 1, 1, 1]);
  });

  it("falhou antes de sair e de novo, com alguém já avisado: não volta para a fila", async () => {
    falhaPara("ana", new Error("push_subscriptions_read_failed"));
    const id = acontece("APPOINTMENT_CREATED", noHorario(AS_10));
    await expect(processa(id)).rejects.toBeInstanceOf(OutboxDeliveryUncertainError);
  });

  it("nada saiu para ninguém: pode tentar de novo", async () => {
    m.push.mockRejectedValue(new Error("push_subscriptions_read_failed"));
    const id = acontece("APPOINTMENT_CREATED", noHorario(AS_10));
    await expect(processa(id)).rejects.toThrow("push_subscriptions_read_failed");
  });
});

describe("chegada do cliente", () => {
  const chega = (autor: string | null) => {
    m.sb = makeSupabaseMock(tabelas, { gravar: true });
    return avisarChegadaDoCliente({ lojaId: LOJA, agendamentoId: HORARIO, autor });
  };

  it("avisa só a profissional do horário", async () => {
    await chega("recepcao");
    expect(recebidos()).toEqual({ ana: "Cliente chegou" });
    expect(m.push.mock.calls[0]![1].body).toMatch(/^Eva, Corte, /);
  });

  it("a própria profissional registrou, ou já saiu da equipe: ninguém recebe", async () => {
    await chega("ana");
    tabelas.appointments![0]!.professional_id = "ficha-saiu";
    await chega("recepcao");
    expect(m.push).not.toHaveBeenCalled();
  });

  it("falha do push não sobe para quem registrou a chegada", async () => {
    m.push.mockRejectedValue(new Error("fora do ar"));
    await expect(chega("recepcao")).resolves.toBeUndefined();
  });
});
