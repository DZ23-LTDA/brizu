import { beforeEach, describe, expect, it, vi } from "vitest";

// Status e check-in passam pelas funções do banco (migração 20261124001920): a sessão
// do usuário só tem SELECT em appointments, então nenhum caminho do servidor pode
// gravar o status por UPDATE direto. Aqui: o servidor confere a loja, chama a função
// certa e traduz as respostas; a regra (quem, transição, histórico) é provada no
// banco (prova SQL da migração).

const AG = "11111111-1111-4111-8111-111111111111";
const LOJA = "22222222-2222-4222-8222-222222222222";
const INICIO = "2031-01-01T10:00:00Z";

const estado = vi.hoisted(() => ({
  doLoja: true as boolean,
  rpcs: [] as Array<{ quem: string; nome: string; args: unknown }>,
  resposta: null as unknown,
  updates: 0,
  filtros: [] as Array<{ quem: string; col: string; val: unknown }>,
  leituraQr: true as boolean,
  // G1b: a loja do check-in é lida à parte, pelo shop_id que a função devolveu
  leituraLoja: true as boolean,
  tabelas: [] as string[],
  comandasAbertas: [] as Array<{ id: string }>,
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
vi.mock("@tanstack/react-start/server", () => ({ getRequest: () => new Request("http://x") }));
vi.mock("@/lib/infra/rate-limit.server", () => ({
  checkRateLimit: async () => ({ allowed: true }),
  getClientIp: () => "1.1.1.1",
}));
const chegada = vi.hoisted(() => vi.fn());
vi.mock("@/lib/infra/push-da-equipe.server", () => ({ avisarChegadaDoCliente: chegada }));
vi.mock("@/integrations/supabase/auth-middleware", () => ({
  requireSupabaseAuth: {},
  requireSupabaseAuthOuSuporte: {},
}));
vi.mock("@/lib/infra/logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

function cliente(quem: string) {
  return {
    from: (tabela: string) => {
      estado.tabelas.push(tabela);
      const q: Record<string, unknown> = {};
      for (const m of ["select", "in"]) q[m] = () => q;
      q.eq = (col: string, val: unknown) => {
        estado.filtros.push({ quem, col, val });
        return q;
      };
      q.update = () => {
        estado.updates += 1;
        return q;
      };
      q.limit = async () => ({ data: estado.comandasAbertas, error: null });
      q.maybeSingle = async () =>
        quem === "admin" && tabela === "shops"
          ? {
              data: estado.leituraLoja
                ? {
                    name: "Loja QR",
                    slug: "loja-qr",
                    phone: "(11) 98765-4321",
                    timezone: "America/Manaus",
                  }
                : null,
              error: estado.leituraLoja ? null : { message: "fora" },
            }
          : quem === "admin"
            ? {
                data: estado.leituraQr
                  ? {
                      id: AG,
                      shop_id: LOJA,
                      starts_at: "2031-01-01T10:00:00Z",
                      clients: { name: "Ana" },
                      services: { name: "Corte" },
                      shops: { name: "Loja" },
                    }
                  : null,
                error: null,
              }
            : { data: estado.doLoja ? { id: AG } : null, error: null };
      q.single = async () => ({
        data: {
          id: AG,
          shop_id: LOJA,
          status: "confirmed",
          starts_at: "2031-01-01T10:00:00Z",
          checked_in_at: null,
          clients: { name: "Ana" },
          services: { name: "Corte" },
          shops: { name: "Loja" },
        },
        error: null,
      });
      return q;
    },
    rpc: async (nome: string, args: unknown) => {
      estado.rpcs.push({ quem, nome, args });
      return { data: estado.resposta, error: null };
    },
  };
}

vi.mock("@/integrations/supabase/client.server", () => ({ supabaseAdmin: cliente("admin") }));

const { setAppointmentStatusServer } = await import("@/lib/financeiro/consumption.functions");
const { checkInPelaEquipe, checkInByToken } = await import("@/lib/agenda-v2.functions");

type Fn = (a: { data: unknown; context?: unknown }) => Promise<Record<string, unknown>>;
const contexto = { userId: "u1", supabase: cliente("sessao") };

beforeEach(() => {
  chegada.mockReset().mockResolvedValue(undefined);
  estado.doLoja = true;
  estado.rpcs = [];
  estado.resposta = null;
  estado.updates = 0;
  estado.filtros = [];
  estado.leituraQr = true;
  estado.leituraLoja = true;
  estado.tabelas = [];
});

describe("setAppointmentStatusServer (confirmar, voltar a pendente, falta)", () => {
  const mudar = (status: string) =>
    (setAppointmentStatusServer as unknown as Fn)({
      data: { shopId: LOJA, appointmentId: AG, status },
      context: contexto,
    });

  it.each(["confirmed", "pending", "no_show"])(
    "'%s' vai pela função do banco, pela SESSÃO do usuário, sem UPDATE direto",
    async (status) => {
      estado.resposta = { ok: true, status, idempotente: false };
      expect(await mudar(status)).toMatchObject({ ok: true, status, idempotentHit: false });
      expect(estado.rpcs).toEqual([
        {
          quem: "sessao",
          nome: "brizu_mudar_status_atendimento",
          args: { _appointment_id: AG, _status: status },
        },
      ]);
      expect(estado.updates).toBe(0);
    },
  );

  it("repetição é idempotente", async () => {
    estado.resposta = { ok: true, status: "confirmed", idempotente: true };
    expect(await mudar("confirmed")).toMatchObject({ ok: true, idempotentHit: true });
  });

  it("transição recusada vira INVALID_STATE; sem acesso vira NOT_FOUND", async () => {
    estado.resposta = { ok: false, code: "ESTADO_INVALIDO", status: "no_show" };
    expect(await mudar("confirmed")).toEqual({ ok: false, code: "INVALID_STATE" });
    estado.resposta = { ok: false, code: "NAO_ENCONTRADO" };
    expect(await mudar("confirmed")).toEqual({ ok: false, code: "NOT_FOUND" });
  });

  it("loja em modo leitura (plano vencido) vira READ_ONLY, sem exceção", async () => {
    estado.resposta = { ok: false, code: "LOJA_SOMENTE_LEITURA" };
    expect(await mudar("confirmed")).toEqual({ ok: false, code: "READ_ONLY" });
  });

  it("falta: devolve o evento que o banco gravou na mesma transação", async () => {
    estado.resposta = {
      ok: true,
      status: "no_show",
      idempotente: false,
      event_id: "evt-1",
      charge_amount: "16.67",
    };
    expect(await mudar("no_show")).toMatchObject({
      ok: true,
      falta: { eventId: "evt-1", chargeAmount: 16.67 },
    });
  });

  it("falta com comanda ainda aberta avisa; confirmar nem procura comanda", async () => {
    estado.comandasAbertas = [{ id: "com-1" }];
    estado.resposta = {
      ok: true,
      status: "no_show",
      idempotente: false,
      event_id: "evt-1",
      charge_amount: 0,
    };
    expect(await mudar("no_show")).toMatchObject({ ok: true, comandaAberta: true });
    estado.tabelas = [];
    estado.resposta = { ok: true, status: "confirmed", idempotente: false };
    expect(await mudar("confirmed")).toMatchObject({ ok: true, comandaAberta: false });
    expect(estado.tabelas).not.toContain("comandas");
    estado.comandasAbertas = [];
  });

  it("confirmar não devolve evento de falta", async () => {
    estado.resposta = { ok: true, status: "confirmed", idempotente: false };
    expect(await mudar("confirmed")).not.toHaveProperty("falta");
  });

  it("cliente que já chegou não vira falta: ARRIVED, sem exceção", async () => {
    estado.resposta = { ok: false, code: "JA_CHEGOU", status: "confirmed" };
    expect(await mudar("no_show")).toEqual({ ok: false, code: "ARRIVED" });
  });

  it("sessão expirada no banco vira SESSION_EXPIRED, sem exceção (20261124001950)", async () => {
    estado.resposta = { ok: false, code: "SEM_SESSAO" };
    expect(await mudar("confirmed")).toEqual({ ok: false, code: "SESSION_EXPIRED" });
  });

  it("atendimento de outra loja: nem chega à função", async () => {
    estado.doLoja = false;
    expect(await mudar("confirmed")).toEqual({ ok: false, code: "NOT_FOUND" });
    expect(estado.rpcs).toHaveLength(0);
  });
});

describe("checkInPelaEquipe (Hoje)", () => {
  const checkin = () =>
    (checkInPelaEquipe as unknown as Fn)({
      data: { shopId: LOJA, appointmentId: AG },
      context: contexto,
    });

  it("confere a loja e chama a função pela sessão do usuário", async () => {
    estado.resposta = { ok: true, ja_feito: false };
    expect(await checkin()).toEqual({ ok: true, ja_feito: false });
    expect(estado.rpcs).toEqual([
      { quem: "sessao", nome: "brizu_checkin_atendimento", args: { _appointment_id: AG } },
    ]);
    expect(estado.updates).toBe(0);
  });

  it("atendimento de outra loja: NAO_ENCONTRADO sem chamar a função", async () => {
    estado.doLoja = false;
    expect(await checkin()).toEqual({ ok: false, code: "NAO_ENCONTRADO" });
    expect(estado.rpcs).toHaveLength(0);
  });

  it("avisa a profissional uma vez, dizendo quem registrou; repetida ou recusada não avisa", async () => {
    estado.resposta = { ok: true, ja_feito: false };
    await checkin();
    await vi.waitFor(() =>
      expect(chegada.mock.calls).toEqual([[{ lojaId: LOJA, agendamentoId: AG, autor: "u1" }]]),
    );
    estado.resposta = { ok: true, ja_feito: true };
    await checkin();
    estado.resposta = { ok: false, code: "EM_FALTA" };
    await checkin();
    expect(chegada).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["falha", () => Promise.reject(new Error("push fora do ar"))],
    ["não responde", () => new Promise(() => {})],
  ])("a chegada vale mesmo se o push %s", async (_, push) => {
    chegada.mockImplementation(push);
    estado.resposta = { ok: true, ja_feito: false };
    expect(await checkin()).toEqual({ ok: true, ja_feito: false });
  });

  it("devolve a recusa do banco (em falta)", async () => {
    estado.resposta = { ok: false, code: "EM_FALTA" };
    expect(await checkin()).toEqual({ ok: false, code: "EM_FALTA" });
  });
});

describe("checkInByToken (QR do cliente)", () => {
  const qr = () => (checkInByToken as unknown as Fn)({ data: { token: "tokendoqr12345" } });

  it("chama a função do banco pelo servidor, sem UPDATE direto", async () => {
    estado.resposta = {
      ok: true,
      ja_feito: false,
      appointment_id: AG,
      shop_id: LOJA,
      starts_at: INICIO,
    };
    chegada.mockRejectedValue(new Error("push fora do ar"));
    expect(await qr()).toMatchObject({ ok: true, already: false });
    // ninguém da equipe registrou: não há autor a deixar de fora
    await vi.waitFor(() =>
      expect(chegada).toHaveBeenCalledWith({ lojaId: LOJA, agendamentoId: AG, autor: null }),
    );
    expect(estado.rpcs).toEqual([
      { quem: "admin", nome: "brizu_checkin_por_token", args: { _token: "tokendoqr12345" } },
    ]);
    expect(estado.updates).toBe(0);
  });

  it.each([
    ["EM_FALTA", "em_falta"],
    ["ENCERRADO", "encerrado"],
    ["NAO_ENCONTRADO", "not_found"],
    // chegada nova fora de 30 min antes até o fim previsto (20261124001950)
    ["FORA_DO_HORARIO", "fora_do_horario"],
  ])("recusa %s vira o erro '%s' para a página", async (code, erro) => {
    estado.resposta = { ok: false, code };
    expect(await qr()).toEqual({ ok: false, error: erro });
  });

  it("já feito é idempotente", async () => {
    estado.resposta = {
      ok: true,
      ja_feito: true,
      appointment_id: AG,
      shop_id: LOJA,
      starts_at: INICIO,
    };
    expect(await qr()).toMatchObject({ ok: true, already: true });
  });

  it("lê o atendimento pelo id que a função travou, não pelo token (nem antes dela)", async () => {
    estado.resposta = {
      ok: true,
      ja_feito: false,
      appointment_id: "ag-travado",
      shop_id: LOJA,
      starts_at: INICIO,
    };
    await qr();
    // nomes pelo atendimento travado; a loja pelo shop_id que a mesma função devolveu
    expect(estado.filtros).toEqual([
      { quem: "admin", col: "id", val: "ag-travado" },
      { quem: "admin", col: "id", val: LOJA },
    ]);
    expect(estado.tabelas).toEqual(["appointments", "shops"]);
  });

  it("G1b: devolve nome, endereço da página e telefone comercial da loja", async () => {
    estado.resposta = {
      ok: true,
      ja_feito: false,
      appointment_id: AG,
      shop_id: LOJA,
      starts_at: INICIO,
    };
    expect(await qr()).toMatchObject({
      ok: true,
      appointment: {
        shopName: "Loja QR",
        shopSlug: "loja-qr",
        shopPhone: "(11) 98765-4321",
        shopTimezone: "America/Manaus",
      },
    });
  });

  it("G1b: leitura dos nomes falhou, mas a loja ainda vem (identidade pelo shop_id)", async () => {
    estado.resposta = {
      ok: true,
      ja_feito: false,
      appointment_id: AG,
      shop_id: LOJA,
      starts_at: INICIO,
    };
    estado.leituraQr = false;
    expect(await qr()).toMatchObject({
      ok: true,
      appointment: { clientName: "", shopName: "Loja QR", shopSlug: "loja-qr" },
    });
  });

  it("G1b: leitura da loja falhou: a chegada segue confirmada, sem identidade inventada", async () => {
    estado.resposta = {
      ok: true,
      ja_feito: false,
      appointment_id: AG,
      shop_id: LOJA,
      starts_at: INICIO,
    };
    estado.leituraLoja = false;
    expect(await qr()).toMatchObject({
      ok: true,
      appointment: { shopName: "", shopSlug: null, shopPhone: null, clientName: "Ana" },
    });
  });

  it("chegada gravada e leitura dos nomes falhou: responde ok (não mente que falhou)", async () => {
    estado.resposta = {
      ok: true,
      ja_feito: false,
      appointment_id: AG,
      shop_id: LOJA,
      starts_at: INICIO,
    };
    estado.leituraQr = false;
    expect(await qr()).toMatchObject({
      ok: true,
      already: false,
      // horário vem da própria função: a página nunca mostra data inválida
      appointment: { startsAt: INICIO },
    });
  });

  it("aviso à loja (n8n) sai com a loja e o id da função, mesmo sem os nomes", async () => {
    const fetchOriginal = globalThis.fetch;
    const chamadas: Array<{ url: string; corpo: Record<string, unknown> }> = [];
    globalThis.fetch = (async (url: string, init: { body: string }) => {
      chamadas.push({ url, corpo: JSON.parse(init.body) });
      return new Response("{}");
    }) as unknown as typeof fetch;
    process.env.N8N_CHECKIN_WEBHOOK_URL = "http://n8n.local/hook";
    try {
      estado.resposta = {
        ok: true,
        ja_feito: false,
        appointment_id: AG,
        shop_id: LOJA,
        starts_at: INICIO,
      };
      estado.leituraQr = false;
      await qr();
      expect(chamadas).toHaveLength(1);
      expect(chamadas[0]!.corpo).toMatchObject({
        event: "checkin.confirmed",
        shop_id: LOJA,
        appointment_id: AG,
        starts_at: INICIO,
      });
    } finally {
      globalThis.fetch = fetchOriginal;
      delete process.env.N8N_CHECKIN_WEBHOOK_URL;
    }
  });

  it("recusa do banco: não lê atendimento nenhum", async () => {
    estado.resposta = { ok: false, code: "EM_FALTA" };
    await qr();
    expect(estado.filtros).toEqual([]);
  });
});
