import { beforeEach, describe, expect, it, vi } from "vitest";

// A recorrência passa pelas funções do banco (migração
// 20261124001940): a sessão só lê appointments. Aqui: o servidor chama a função certa
// pela SESSÃO do usuário (nunca pelo cliente admin), sem UPDATE direto, e traduz as
// respostas. A regra (quem, choque de horário, histórico) é provada no banco.

const PAI = "11111111-1111-4111-8111-111111111111";

const estado = vi.hoisted(() => ({
  rpcs: [] as Array<{ quem: string; nome: string; args: unknown }>,
  resposta: null as unknown,
  erroRpc: null as null | { message: string },
  erroAdmin: null as null | { message: string; code?: string },
  updates: 0,
  servico: { price: 90, duration_minutes: 60 } as null | {
    price: number;
    duration_minutes: number;
  },
  reserva: null as null | { expires_at: string },
  lidasReservas: 0,
}));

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
vi.mock("@/lib/infra/logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
vi.mock("@/lib/sofia/sofia-sales-hint-persistence.server", () => ({
  attemptOpportunityConversion: vi.fn(),
}));

function cliente(quem: string) {
  return {
    from: (tabela: string) => {
      const q: Record<string, unknown> = {};
      for (const m of ["select", "eq", "in", "gt", "lt", "order", "limit"]) q[m] = () => q;
      q.update = () => {
        estado.updates += 1;
        return q;
      };
      q.maybeSingle = async () => {
        if (tabela === "appointment_holds") {
          estado.lidasReservas += 1;
          return { data: estado.reserva, error: null };
        }
        return tabela === "services"
          ? { data: estado.servico, error: null }
          : { data: { shop_id: "loja", client_id: "cli" }, error: null };
      };
      return q;
    },
    rpc: async (nome: string, args: unknown) => {
      estado.rpcs.push({ quem, nome, args });
      return {
        data: estado.resposta,
        error: quem === "admin" && estado.erroAdmin ? estado.erroAdmin : estado.erroRpc,
      };
    },
  };
}
vi.mock("@/integrations/supabase/client.server", () => ({ supabaseAdmin: cliente("admin") }));

const { createRecurringAppointments, desfazerChegada, previewRecurringAppointments } =
  await import("@/lib/agenda-v2.functions");
const { bookAppointmentAdmin } = await import("@/lib/booking-admin.functions");
const {
  MENSAGEM_CONFLITO_GOOGLE,
  MENSAGEM_FORA_DO_EXPEDIENTE,
  MENSAGEM_TENTE_DE_NOVO,
  ehConflitoGoogle,
  ehForaDoExpediente,
  erroDeImpasse,
  mensagemDoMover,
  mensagemDoAgendarComPacote,
  mensagemDoDesfazerChegada,
} = await import("@/lib/agenda-acoes");

type Fn = (a: { data: unknown; context?: unknown }) => Promise<Record<string, unknown>>;
const contexto = { userId: "u1", supabase: cliente("sessao") };

beforeEach(() => {
  estado.rpcs = [];
  estado.resposta = null;
  estado.erroRpc = null;
  estado.erroAdmin = null;
  estado.updates = 0;
  estado.servico = { price: 90, duration_minutes: 60 };
  estado.reserva = null;
  estado.lidasReservas = 0;
});

const FUSO = "America/Sao_Paulo";

describe("createRecurringAppointments (recorrência)", () => {
  const recorrer = (extra: Record<string, unknown> = {}) =>
    (createRecurringAppointments as unknown as Fn)({
      data: { parentId: PAI, freq: "WEEKLY", count: 3, ...extra },
      context: contexto,
    });

  it("chama a função do banco pela sessão, uma vez, sem UPDATE nem cliente admin", async () => {
    estado.resposta = {
      ok: true,
      created: 2,
      criadas: [{ appointment_id: "a1", starts_at: "x1", ultimo_dia_do_mes: false }],
      skipped: [{ starts_at: "x", reason: "ocupado" }],
    };
    expect(await recorrer()).toEqual({
      ok: true,
      created: 2,
      criadas: [{ appointment_id: "a1", starts_at: "x1", ultimo_dia_do_mes: false }],
      skipped: [{ starts_at: "x", reason: "ocupado" }],
    });
    expect(estado.rpcs).toEqual([
      {
        quem: "sessao",
        nome: "brizu_criar_recorrencia",
        args: {
          _parent_id: PAI,
          _freq: "WEEKLY",
          _count: 3,
          _confirmar_expediente_em: [],
          _confirmar_google_em: [],
        },
      },
    ]);
    expect(estado.updates).toBe(0);
  });

  it("as datas confirmadas por aviso vão para o banco, cada lista no seu parâmetro", async () => {
    estado.resposta = { ok: true, created: 1, criadas: [], skipped: [] };
    await recorrer({
      confirmarExpedienteEm: ["2027-01-05T21:00:00.000Z"],
      confirmarGoogleEm: ["2027-01-12T13:00:00.000Z"],
    });
    expect(estado.rpcs[0]!.args).toMatchObject({
      _confirmar_expediente_em: ["2027-01-05T21:00:00.000Z"],
      _confirmar_google_em: ["2027-01-12T13:00:00.000Z"],
    });
  });

  it("recusa no servidor uma lista de confirmação com mais de 52 datas, sem chamar o banco", async () => {
    const muitas = Array.from({ length: 53 }, (_, i) =>
      new Date(Date.UTC(2027, 0, i + 1)).toISOString(),
    );
    await expect(recorrer({ confirmarGoogleEm: muitas })).rejects.toThrow();
    expect(estado.rpcs).toEqual([]);
  });

  it.each([
    ["NAO_ENCONTRADO", "not_authorized"],
    ["PLANO_SEM_AGENDA", "plan_no_agenda"],
    ["JA_RECORRENTE", "JA_RECORRENTE"],
  ])("recusa %s vira o erro %s", async (code, erro) => {
    estado.resposta = { ok: false, code };
    await expect(recorrer()).rejects.toThrow(erro);
  });

  it("erro da chamada não passa calado", async () => {
    estado.erroRpc = { message: "rede" };
    await expect(recorrer()).rejects.toThrow("recorrencia_falhou");
  });
});

describe("previewRecurringAppointments (prévia da tela Repetir)", () => {
  const prever = (count = 3) =>
    (previewRecurringAppointments as unknown as Fn)({
      data: { parentId: PAI, freq: "MONTHLY", count },
      context: contexto,
    });

  it("chama a prévia do banco pela sessão e devolve as datas", async () => {
    const datas = [
      {
        ordem: 1,
        starts_at: "2027-02-28T13:00:00Z",
        ends_at: "2027-02-28T14:00:00Z",
        ultimo_dia_do_mes: true,
        avisos: ["fora_do_expediente"],
        recusa: null,
      },
    ];
    estado.resposta = { ok: true, freq: "MONTHLY", count: 3, datas };
    expect(await prever()).toEqual({ ok: true, datas });
    expect(estado.rpcs).toEqual([
      {
        quem: "sessao",
        nome: "brizu_prever_recorrencia",
        args: { _parent_id: PAI, _freq: "MONTHLY", _count: 3 },
      },
    ]);
  });

  it("mais de 52 datas é recusado no servidor, sem chamar o banco", async () => {
    await expect(prever(53)).rejects.toThrow();
    expect(estado.rpcs).toEqual([]);
  });

  it.each([
    ["NAO_ENCONTRADO", "not_authorized"],
    ["PLANO_SEM_AGENDA", "plan_no_agenda"],
    ["PRECO_ZERO_SEM_RECORRENCIA", "PRECO_ZERO_SEM_RECORRENCIA"],
  ])("recusa da série %s vira o erro %s", async (code, erro) => {
    estado.resposta = { ok: false, code };
    await expect(prever()).rejects.toThrow(erro);
  });

  it("erro da chamada não passa calado", async () => {
    estado.erroRpc = { message: "rede" };
    await expect(prever()).rejects.toThrow("previa_falhou");
  });
});
describe("bookAppointmentAdmin (agendamento rápido)", () => {
  const reservar = (corpo: Record<string, unknown>) =>
    (bookAppointmentAdmin as unknown as Fn)({ data: corpo, context: contexto });
  const corpo = {
    shop_id: "22222222-2222-4222-8222-222222222222",
    professional_id: "33333333-3333-4333-8333-333333333333",
    service_id: "44444444-4444-4444-8444-444444444444",
    client_id: "55555555-5555-4555-8555-555555555555",
    starts_at: "2031-01-01T10:00:00Z",
    ends_at: "2031-01-01T11:00:00Z",
    price: 90,
  };

  it("chama book_appointment_admin_authorized pelo servidor com o ATOR da sessão", async () => {
    estado.resposta = [{ ok: true, appointment_id: "ag-novo", error: null }];
    // um _actor_id no corpo não passa pela validação nem chega à função
    expect(await reservar({ ...corpo, _actor_id: "atacante" })).toEqual({
      ok: true,
      appointment_id: "ag-novo",
      error: null,
    });
    // 1º a defesa em profundidade (vínculo com a loja, pela sessão), depois o servidor
    expect(estado.rpcs.map((c) => `${c.quem}:${c.nome}`)).toEqual([
      "sessao:is_shop_member",
      "admin:book_appointment_admin_authorized",
    ]);
    expect(estado.rpcs[1]).toMatchObject({
      quem: "admin",
      nome: "book_appointment_admin_authorized",
      args: { _actor_id: "u1", _shop_id: corpo.shop_id },
    });
  });

  it("sem vínculo com a loja: nem chega ao servidor (service_role)", async () => {
    estado.resposta = false;
    expect(await reservar(corpo)).toEqual({
      ok: false,
      appointment_id: null,
      error: "not_authorized",
    });
    expect(estado.rpcs.map((c) => c.nome)).toEqual(["is_shop_member"]);
  });

  it("fora do escopo da loja (42501): not_authorized, sem exceção", async () => {
    estado.resposta = true;
    estado.erroAdmin = { message: "not_authorized", code: "42501" };
    expect(await reservar(corpo)).toEqual({
      ok: false,
      appointment_id: null,
      error: "not_authorized",
    });
  });

  it("conflito de horário: devolve o código do banco", async () => {
    estado.resposta = [{ ok: false, appointment_id: null, error: "slot_taken" }];
    expect(await reservar(corpo)).toMatchObject({ ok: false, error: "slot_taken" });
    // só a recusa da reserva de pagamento busca a validade
    expect(estado.lidasReservas).toBe(0);
  });

  it("reserva de pagamento viva (20261124002310): devolve até quando ela vale", async () => {
    estado.resposta = [{ ok: false, appointment_id: null, error: "horario_reservado_pagamento" }];
    estado.reserva = { expires_at: "2031-01-01T13:20:00Z" };
    expect(await reservar(corpo)).toEqual({
      ok: false,
      appointment_id: null,
      error: "horario_reservado_pagamento",
      ate: "2031-01-01T13:20:00Z",
    });
    expect(estado.lidasReservas).toBe(1);
  });

  it("reserva de pagamento que venceu entre a recusa e a busca: sem validade", async () => {
    estado.resposta = [{ ok: false, appointment_id: null, error: "horario_reservado_pagamento" }];
    expect(await reservar(corpo)).toEqual({
      ok: false,
      appointment_id: null,
      error: "horario_reservado_pagamento",
    });
  });

  it("agenda do Google (20261124002320): só confirma quando a tela manda true", async () => {
    estado.resposta = [{ ok: false, appointment_id: null, error: "conflito_google" }];
    expect(await reservar(corpo)).toMatchObject({ ok: false, error: "conflito_google" });
    expect(estado.rpcs[1].args).toMatchObject({ _confirmar_google: false });
    estado.rpcs = [];
    estado.resposta = [{ ok: true, appointment_id: "ag-novo", error: null }];
    await reservar({ ...corpo, confirmar_google: true });
    expect(estado.rpcs[1].args).toMatchObject({ _confirmar_google: true });
  });

  it("fora do expediente (20261124002370): só confirma quando a tela manda true", async () => {
    estado.resposta = [{ ok: false, appointment_id: null, error: "fora_do_expediente" }];
    expect(await reservar(corpo)).toMatchObject({ ok: false, error: "fora_do_expediente" });
    expect(estado.rpcs[1].args).toMatchObject({
      _confirmar_expediente: false,
      _confirmar_google: false,
    });
    estado.rpcs = [];
    estado.resposta = [{ ok: true, appointment_id: "ag-novo", error: null }];
    await reservar({ ...corpo, confirmar_expediente: true, confirmar_google: true });
    expect(estado.rpcs[1].args).toMatchObject({
      _confirmar_expediente: true,
      _confirmar_google: true,
    });
  });

  it("impasse de travas no banco (40P01): try_again, não a mensagem crua", async () => {
    estado.resposta = true;
    estado.erroAdmin = { message: "deadlock detected", code: "40P01" };
    expect(await reservar(corpo)).toEqual({
      ok: false,
      appointment_id: null,
      error: "try_again",
    });
  });

  it("o preço gravado é o do serviço cadastrado (sem preço no corpo)", async () => {
    estado.resposta = [{ ok: true, appointment_id: "ag-novo", error: null }];
    const semPreco: Record<string, unknown> = { ...corpo };
    delete semPreco.price;
    await reservar(semPreco);
    expect(estado.rpcs[1].args).toMatchObject({ _price: 90 });
  });

  it("preço do corpo diferente do cadastro: PRECO_DIVERGENTE sem chamar a reserva", async () => {
    estado.resposta = true; // é membro da loja
    expect(await reservar({ ...corpo, price: 0 })).toMatchObject({
      ok: false,
      error: "PRECO_DIVERGENTE",
    });
    expect(estado.rpcs.map((c) => c.nome)).toEqual(["is_shop_member"]);
  });

  it.each([
    ["fim mais curto que o serviço", { ends_at: "2031-01-01T10:01:00Z" }],
    ["fim mais longo que o serviço", { ends_at: "2031-01-01T16:00:00Z" }],
  ])("%s: DURACAO_INVALIDA sem chamar a reserva", async (_caso, troca) => {
    estado.resposta = true; // é membro da loja
    expect(await reservar({ ...corpo, ...troca })).toMatchObject({
      ok: false,
      error: "DURACAO_INVALIDA",
    });
    expect(estado.rpcs.map((c) => c.nome)).toEqual(["is_shop_member"]);
  });

  it("serviço de outra loja (não encontrado): recusa sem chamar a reserva", async () => {
    estado.servico = null;
    estado.resposta = true; // é membro da loja
    expect(await reservar(corpo)).toMatchObject({ ok: false, error: "DURACAO_INVALIDA" });
    expect(estado.rpcs.map((c) => c.nome)).toEqual(["is_shop_member"]);
  });
});

describe("mensagens do agendamento rápido (com e sem pacote)", () => {
  it.each([
    ["slot_taken", /conflito/],
    ["PACOTE_ESGOTADO", /não tem mais sessões/],
    ["PACOTE_NAO_COBRE", /não cobre/],
    ["NAO_AUTORIZADO", /permissão/],
    ["not_authorized", /permissão/],
    ["DURACAO_INVALIDA", /duração do serviço mudou/],
    ["PRECO_DIVERGENTE", /preço do serviço mudou/],
    ["SERVICO_INVALIDO", /duração do serviço mudou/],
  ])("%s", (code, texto) => {
    expect(mensagemDoAgendarComPacote(code, FUSO)).toMatch(texto);
  });
});
describe("desfazerChegada (20261124001950)", () => {
  const desfazer = (motivo: string) =>
    (desfazerChegada as unknown as Fn)({
      data: { appointmentId: PAI, motivo },
      context: contexto,
    });

  it("chama a função do banco pela SESSÃO, sem cliente admin nem UPDATE", async () => {
    estado.resposta = { ok: true, ja_desfeita: false };
    expect(await desfazer("marcado no cliente errado")).toEqual({ ok: true, ja_desfeita: false });
    expect(estado.rpcs).toEqual([
      {
        quem: "sessao",
        nome: "brizu_desfazer_chegada",
        args: { _appointment_id: PAI, _motivo: "marcado no cliente errado" },
      },
    ]);
    expect(estado.updates).toBe(0);
  });

  it("erro da chamada ou resposta vazia não passa calado", async () => {
    estado.erroRpc = { message: "rede" };
    await expect(desfazer("motivo qualquer")).rejects.toThrow("desfazer a chegada");
    estado.erroRpc = null;
    estado.resposta = null;
    await expect(desfazer("motivo qualquer")).rejects.toThrow("desfazer a chegada");
  });

  it.each([
    [{ ok: true, ja_desfeita: false }, true, /Chegada desfeita/],
    // 20261124001970: o status de antes da chegada volta
    [{ ok: true, ja_desfeita: false, status: "pending" }, true, /voltou para pendente/],
    [{ ok: true, ja_desfeita: false, status: "confirmed" }, true, /continua confirmado/],
    [{ ok: true, ja_desfeita: true }, true, /já tinha sido desfeita/],
    [{ ok: false, code: "MOTIVO_OBRIGATORIO" }, false, /motivo/],
    [{ ok: false, code: "NAO_ENCONTRADO" }, false, /dona ou a gerência/],
    [{ ok: false, code: "ENCERRADO", status: "completed" }, false, /encerrado/],
    [{ ok: false, code: "LOJA_SOMENTE_LEITURA" }, false, /regularizado pela dona/],
    [{ ok: false, code: "SEM_SESSAO" }, false, /sessão expirou/],
  ] as const)("mensagem para %j", (r, ok, texto) => {
    const m = mensagemDoDesfazerChegada(r);
    expect(m.ok).toBe(ok);
    expect(m.texto).toMatch(texto);
  });
});

describe("mensagens do mover", () => {
  it.each([
    ["HORARIO_OCUPADO", /conflito/],
    ["BLOQUEADO", /bloqueado/],
    ["DATA_INVALIDA", /já passou/],
    ["LOJA_SOMENTE_LEITURA", /regularizado pela dona/],
    ["SEM_SESSAO", /sessão expirou/],
  ])("%s", (code, texto) => {
    expect(mensagemDoMover(code, FUSO)).toMatch(texto);
  });

  it("reserva de pagamento viva: diz até que horas, no relógio da loja", () => {
    // 13:20 UTC = 10:20 em São Paulo
    expect(mensagemDoMover("HORARIO_RESERVADO_PAGAMENTO", FUSO, "2031-01-01T13:20:00Z")).toBe(
      "Horário reservado para pagamento online até 10:20.",
    );
    // sem a validade (ou ilegível): a mesma recusa, sem o horário
    expect(
      mensagemDoMover("HORARIO_RESERVADO_PAGAMENTO", "America/Manaus", "2031-01-01T13:20:00Z"),
    ).toBe("Horário reservado para pagamento online até 09:20.");
    expect(mensagemDoMover("HORARIO_RESERVADO_PAGAMENTO", FUSO)).toBe(
      "Horário reservado para pagamento online.",
    );
    expect(mensagemDoMover("HORARIO_RESERVADO_PAGAMENTO", FUSO, "lixo")).toBe(
      "Horário reservado para pagamento online.",
    );
  });
});

describe("reserva de pagamento e impasse no agendamento rápido", () => {
  it("horario_reservado_pagamento com a validade", () => {
    expect(
      mensagemDoAgendarComPacote("horario_reservado_pagamento", FUSO, "2031-01-01T13:20:00Z"),
    ).toBe("Horário reservado para pagamento online até 10:20.");
  });

  it("try_again pede para tentar de novo", () => {
    expect(mensagemDoAgendarComPacote("try_again", FUSO)).toBe(MENSAGEM_TENTE_DE_NOVO);
    expect(MENSAGEM_TENTE_DE_NOVO).toBe("Não deu para concluir agora. Tente de novo.");
  });

  it("conflito com o Google: o aviso nos dois caminhos e o reconhecimento do código", () => {
    expect(mensagemDoAgendarComPacote("conflito_google", FUSO)).toBe(MENSAGEM_CONFLITO_GOOGLE);
    expect(mensagemDoMover("CONFLITO_GOOGLE", FUSO)).toBe(MENSAGEM_CONFLITO_GOOGLE);
    expect(ehConflitoGoogle("conflito_google")).toBe(true);
    expect(ehConflitoGoogle("CONFLITO_GOOGLE")).toBe(true);
    expect(ehConflitoGoogle("slot_taken")).toBe(false);
    expect(ehConflitoGoogle(null)).toBe(false);
  });

  it("fora do expediente: o aviso nos dois caminhos e o reconhecimento do código", () => {
    expect(mensagemDoAgendarComPacote("fora_do_expediente", FUSO)).toBe(
      MENSAGEM_FORA_DO_EXPEDIENTE,
    );
    expect(mensagemDoMover("FORA_DO_EXPEDIENTE", FUSO)).toBe(MENSAGEM_FORA_DO_EXPEDIENTE);
    expect(ehForaDoExpediente("fora_do_expediente")).toBe(true);
    expect(ehForaDoExpediente("FORA_DO_EXPEDIENTE")).toBe(true);
    expect(ehForaDoExpediente("conflito_google")).toBe(false);
    expect(ehForaDoExpediente(undefined)).toBe(false);
  });

  it("erroDeImpasse só reconhece o 40P01", () => {
    expect(erroDeImpasse({ code: "40P01", message: "deadlock detected" })).toBe(true);
    expect(erroDeImpasse({ code: "23P01" })).toBe(false);
    expect(erroDeImpasse(new Error("40P01"))).toBe(false);
    expect(erroDeImpasse(null)).toBe(false);
  });
});
