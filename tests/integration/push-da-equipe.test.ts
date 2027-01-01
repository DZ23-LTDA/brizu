import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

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
/** o que o banco responde sobre o anúncio de cada evento (tests/sql/avisos-uma-vez.sql prova a regra) */
let anuncio: Record<string, string>;
/** private.brizu_avisos_enviados: a situação de cada conta em cada evento */
let avisados: Map<string, string>;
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
    autor: null,
    payload: { ...payload, version },
  });
  return `ev-${version}`;
}
/** o banco anota no evento a conta de quem fez */
const feitoPor = (quem: string) => {
  eventos.at(-1)!.autor = quem;
};
const banco = {
  brizu_anunciar_horario: (a: unknown) => {
    const { _evento } = a as { _evento: string };
    const e = eventos.find((x) => x.id === _evento)!;
    return anuncio[_evento] ?? (e.event_type === "APPOINTMENT_CREATED" ? "agora" : "ja");
  },
  brizu_reservar_avisos: (a: unknown) => {
    const { _evento, _contas } = a as { _evento: string; _contas: string[] };
    const livres = _contas.filter((c) =>
      [undefined, "falhou"].includes(avisados.get(`${_evento} ${c}`)),
    );
    for (const c of livres) avisados.set(`${_evento} ${c}`, "enviando");
    return livres;
  },
  brizu_anotar_avisos: (a: unknown) => {
    const { _evento, _situacoes } = a as { _evento: string; _situacoes: Record<string, string> };
    for (const [c, s] of Object.entries(_situacoes)) avisados.set(`${_evento} ${c}`, s);
    return null;
  },
};
async function processa(id: string, naFila: Linha = {}) {
  m.push.mockClear();
  const e = eventos.find((x) => x.id === id)!;
  m.sb = makeSupabaseMock({ ...tabelas, domain_events: eventos }, { gravar: true, rpc: banco });
  await m.canais.get("push")!({
    id: `fila-${id}`,
    tenant_id: LOJA,
    event_id: id,
    event_type: String(e.event_type),
    aggregate_id: HORARIO,
    payload: { appointment_id: HORARIO, event_type: e.event_type, ...naFila },
  });
}
const recebidos = () =>
  Object.fromEntries(m.push.mock.calls.map(([quem, aviso]) => [quem, aviso.title]).sort());
const GESTAO_E_RECEPCAO = ["dona", "gerente", "recepcao", "socia"];
const todos = (titulo: string, quem: string[]) => Object.fromEntries(quem.map((q) => [q, titulo]));

beforeEach(() => {
  eventos = [];
  anuncio = {};
  avisados = new Map();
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
    appointments: [
      {
        id: HORARIO,
        shop_id: LOJA,
        client_id: "cliente",
        professional_id: "ficha-ana",
        service_id: "corte",
        starts_at: AS_10,
        agendado_por: null,
        status: "confirmed",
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

  // Barba leva 90 minutos; o Corte, 60
  const barba = (inicio: string, extra: Linha = {}) =>
    noHorario(inicio, {
      service_id: "barba",
      ends_at: new Date(Date.parse(inicio) + 5_400_000).toISOString(),
      ...extra,
    });

  it.each([
    ["só a duração mudou", "Serviço do horário alterado", barba(AS_10)],
    ["o começo também mudou", "Agendamento remarcado", barba(AS_15)],
  ])("serviço trocado, %s: %s", async (_caso, titulo, depois) => {
    acontece("APPOINTMENT_CREATED", noHorario(AS_10));
    await processa(acontece("APPOINTMENT_UPDATED", depois));
    expect(recebidos()).toMatchObject(todos(titulo, ["ana", ...GESTAO_E_RECEPCAO]));
  });

  it("serviço trocado por outro da mesma duração: a equipe segue sem aviso", async () => {
    acontece("APPOINTMENT_CREATED", noHorario(AS_10));
    await processa(acontece("APPOINTMENT_UPDATED", noHorario(AS_10, { service_id: "barba" })));
    expect(Object.keys(recebidos())).toEqual(["conta-do-cliente"]);
  });

  it("outro profissional leva mais tempo, no mesmo começo: passou de mão, não foi remarcado", async () => {
    acontece("APPOINTMENT_CREATED", noHorario(AS_10));
    const id = acontece("APPOINTMENT_UPDATED", barba(AS_10, { professional_id: "ficha-bia" }));
    await processa(id);
    expect(recebidos().dona).toBe("Horário passou para outro profissional");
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

  it("a equipe mudou a hora: daqui só sai o aviso da equipe, porque o cliente recebe a hora nova à parte", async () => {
    acontece("APPOINTMENT_CREATED", noHorario(AS_10));
    await processa(acontece("APPOINTMENT_UPDATED", noHorario(AS_15)), { cliente_a_parte: true });
    expect(recebidos()).toEqual(todos("Agendamento remarcado", ["ana", ...GESTAO_E_RECEPCAO]));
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

describe("o que o banco responde sobre o anúncio do horário", () => {
  const pendente = noHorario(AS_10, { status: "pending" });
  const soOCliente = ["conta-do-cliente"];

  it("reserva à espera do pagamento: só o cliente; confirmada, a equipe lê 'novo'", async () => {
    const criado = acontece("APPOINTMENT_CREATED", pendente);
    anuncio[criado] = "calado";
    await processa(criado);
    expect(Object.keys(recebidos())).toEqual(soOCliente);
    const pago = acontece("APPOINTMENT_STATUS_CHANGED", noHorario(AS_10));
    anuncio[pago] = "agora";
    await processa(pago);
    expect(recebidos()).toMatchObject(todos("Novo agendamento", ["ana", ...GESTAO_E_RECEPCAO]));
  });

  it("caiu sem pagar, ou foi remarcada sem pagar: a equipe não sabe de nada", async () => {
    acontece("APPOINTMENT_CREATED", pendente);
    const mudou = acontece("APPOINTMENT_UPDATED", { ...pendente, starts_at: AS_15 });
    const caiu = acontece("APPOINTMENT_STATUS_CHANGED", noHorario(AS_15, { status: "canceled" }));
    for (const id of [mudou, caiu]) {
      anuncio[id] = "calado";
      await processa(id);
      expect(Object.keys(recebidos())).toEqual(soOCliente);
    }
  });

  it("solta depois de trocar de profissional: 'novo' para quem atende; o antigo, que não soube, não recebe", async () => {
    acontece("APPOINTMENT_CREATED", pendente);
    const id = acontece("APPOINTMENT_UPDATED", { ...pendente, professional_id: "ficha-bia" });
    anuncio[id] = "calado";
    await processa(id);
    // a reserva é solta: o mesmo evento volta para a fila, e o cliente não recebe de novo
    anuncio[id] = "agora";
    await processa(id);
    expect(recebidos()).toEqual(todos("Novo agendamento", ["bia", ...GESTAO_E_RECEPCAO]));
  });

  it("o 'criado' que chega depois de outro evento já ter anunciado não avisa em dobro", async () => {
    const criado = acontece("APPOINTMENT_CREATED", noHorario(AS_10));
    anuncio[criado] = "ja";
    await processa(criado);
    expect(Object.keys(recebidos())).toEqual(soOCliente);
  });

  it("a confirmação de um horário já anunciado não avisa de novo; a volta de um cancelado, sim", async () => {
    await processa(acontece("APPOINTMENT_CREATED", pendente));
    await processa(acontece("APPOINTMENT_STATUS_CHANGED", noHorario(AS_10)));
    expect(Object.keys(recebidos())).toEqual(soOCliente);
    await processa(acontece("APPOINTMENT_STATUS_CHANGED", { ...pendente, status: "canceled" }));
    await processa(acontece("APPOINTMENT_STATUS_CHANGED", noHorario(AS_10)));
    expect(recebidos().dona).toBe("Novo agendamento");
  });

  it("a versão anterior ainda está na fila: o cliente recebe na hora, e só a equipe espera", async () => {
    acontece("APPOINTMENT_CREATED", noHorario(AS_10));
    const id = acontece("APPOINTMENT_UPDATED", noHorario(AS_15));
    anuncio[id] = "espera";
    await expect(processa(id)).rejects.toBeInstanceOf(OutboxEstacionarError);
    expect(Object.keys(recebidos())).toEqual(soOCliente);
    anuncio[id] = "ja";
    await processa(id);
    expect(recebidos()).toEqual(todos("Agendamento remarcado", ["ana", ...GESTAO_E_RECEPCAO]));
  });

  it("enquanto espera, quem é cliente e equipe não recebe o texto de cliente", async () => {
    tabelas.clients![0]!.user_id = "recepcao";
    acontece("APPOINTMENT_CREATED", noHorario(AS_10));
    const id = acontece("APPOINTMENT_UPDATED", noHorario(AS_15));
    anuncio[id] = "espera";
    await expect(processa(id)).rejects.toBeInstanceOf(OutboxEstacionarError);
    expect(m.push).not.toHaveBeenCalled();
  });
});

describe("quem fez não recebe o próprio aviso", () => {
  const de = noHorario(AS_10);
  const para = noHorario(AS_15);

  it("a recepção remarca: a dona recebe, ela não", async () => {
    acontece("APPOINTMENT_CREATED", de);
    const id = acontece("APPOINTMENT_UPDATED", para);
    feitoPor("recepcao");
    await processa(id);
    expect(Object.keys(recebidos())).not.toContain("recepcao");
    expect(recebidos().dona).toBe("Agendamento remarcado");
  });

  it("a recepção agenda pelo painel: a dona recebe 'novo', ela não", async () => {
    const id = acontece("APPOINTMENT_CREATED", de);
    feitoPor("recepcao");
    await processa(id);
    expect(Object.keys(recebidos())).not.toContain("recepcao");
    expect(recebidos().dona).toBe("Novo agendamento");
  });

  it("o suporte da plataforma muda o horário: a equipe inteira é avisada", async () => {
    acontece("APPOINTMENT_CREATED", de);
    const id = acontece("APPOINTMENT_UPDATED", para);
    feitoPor("suporte");
    await processa(id);
    expect(recebidos()).toMatchObject(
      todos("Agendamento remarcado", ["ana", ...GESTAO_E_RECEPCAO]),
    );
    expect(Object.keys(recebidos())).not.toContain("suporte");
  });

  it("a gerente cancela: só ela fica de fora", async () => {
    acontece("APPOINTMENT_CREATED", de);
    const id = acontece("APPOINTMENT_STATUS_CHANGED", { ...de, status: "canceled" });
    feitoPor("gerente");
    await processa(id);
    expect(Object.keys(recebidos()).sort()).toEqual(
      ["ana", "conta-do-cliente", "dona", "recepcao", "socia"].sort(),
    );
  });

  it("autor desconhecido: todos recebem", async () => {
    acontece("APPOINTMENT_CREATED", de);
    const id = acontece("APPOINTMENT_UPDATED", para);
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
  feitoPor("recepcao");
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

  const vezes = (quem: string) => m.push.mock.calls.filter(([q]) => q === quem).length;
  const TODOS = ["ana", "conta-do-cliente", ...GESTAO_E_RECEPCAO];

  it("não se sabe se saiu para uma pessoa: as outras recebem, e ninguém recebe de novo", async () => {
    falhaPara("dona", new OutboxDeliveryUncertainError("push_delivery_partial_or_unknown"));
    const id = acontece("APPOINTMENT_CREATED", noHorario(AS_10));
    await processa(id);
    expect(TODOS.map(vezes)).toEqual(TODOS.map(() => 1));
    expect(avisados.get(`${id} dona`)).toBe("incerto");
    await processa(id);
    expect(m.push).not.toHaveBeenCalled();
  });

  it("falhou antes de sair para uma pessoa: a fila repete, e só ela recebe", async () => {
    falhaPara("ana", new Error("push_subscriptions_read_failed"));
    const id = acontece("APPOINTMENT_CREATED", noHorario(AS_10));
    await expect(processa(id)).rejects.toThrow("push_subscriptions_read_failed");
    expect(TODOS.map(vezes)).toEqual(TODOS.map(() => 1));
    m.push.mockResolvedValue({ configured: true, subscriptions: 1, sent: 1, failed: 0 });
    await processa(id);
    expect(recebidos()).toEqual({ ana: "Novo agendamento" });
  });

  it("a equipe espera e o cliente falhou: a espera não gasta as tentativas dele", async () => {
    falhaPara("conta-do-cliente", new Error("push_subscriptions_read_failed"));
    acontece("APPOINTMENT_CREATED", noHorario(AS_10));
    const id = acontece("APPOINTMENT_UPDATED", noHorario(AS_15));
    anuncio[id] = "espera";
    await expect(processa(id)).rejects.toBeInstanceOf(OutboxEstacionarError);
    expect(avisados.get(`${id} conta-do-cliente`)).toBe("falhou");
  });

  describe("o banco cai enquanto os avisos saem", () => {
    const certo = banco.brizu_anotar_avisos;
    let foraDoAr = 0;
    beforeEach(() => {
      vi.useFakeTimers();
      banco.brizu_anotar_avisos = ((a: unknown) =>
        foraDoAr-- > 0 ? { data: null, error: { message: "fora do ar" } } : certo(a)) as never;
    });
    afterEach(() => {
      vi.useRealTimers();
      banco.brizu_anotar_avisos = certo;
    });

    it("volta em segundos: a falha é anotada, e a fila repete só para ela", async () => {
      foraDoAr = 2;
      falhaPara("ana", new Error("push_subscriptions_read_failed"));
      const id = acontece("APPOINTMENT_CREATED", noHorario(AS_10));
      const fim = expect(processa(id)).rejects.toThrow("push_subscriptions_read_failed");
      await vi.advanceTimersByTimeAsync(30_000);
      await fim;
      expect(avisados.get(`${id} ana`)).toBe("falhou");
      expect(avisados.get(`${id} dona`)).toBe("enviado");
    });

    it("não volta: com alguém sem aviso, o evento não é dado como entregue", async () => {
      foraDoAr = 99;
      falhaPara("ana", new Error("push_subscriptions_read_failed"));
      const id = acontece("APPOINTMENT_CREATED", noHorario(AS_10));
      const fim = expect(processa(id)).rejects.toBeInstanceOf(OutboxDeliveryUncertainError);
      await vi.advanceTimersByTimeAsync(30_000);
      await fim;
      expect(TODOS.map(vezes)).toEqual(TODOS.map(() => 1));
    });
  });

  it.each(["brizu_anunciar_horario", "brizu_reservar_avisos"] as const)(
    "o banco não respondeu (%s): nada sai, e a fila tenta de novo",
    async (funcao) => {
      const id = acontece("APPOINTMENT_CREATED", noHorario(AS_10));
      const certo = banco[funcao];
      banco[funcao] = (() => ({ data: null, error: { message: "fora do ar" } })) as never;
      try {
        await expect(processa(id)).rejects.toThrow();
        expect(m.push).not.toHaveBeenCalled();
      } finally {
        banco[funcao] = certo as never;
      }
      await processa(id);
      expect(TODOS.map(vezes)).toEqual(TODOS.map(() => 1));
    },
  );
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

  it.each([
    ["barbearia", "Cliente chegou"],
    ["clinica", "Paciente chegou"],
    ["academia", "Aluno chegou"],
  ])("o título usa a palavra do ramo (%s)", async (ramo, titulo) => {
    tabelas.shops![0]!.ramos = [ramo];
    await chega("recepcao");
    expect(recebidos()).toEqual({ ana: titulo });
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
