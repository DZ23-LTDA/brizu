import { beforeEach, describe, expect, it, vi } from "vitest";

// recordNoShow é quem DECIDE e grava a cobrança da falta. Estes casos travam o que a
// auditoria adversarial apontou: política ilegível não vira falta de valor zero, só se
// registra falta de atendimento que está em falta, e a corrida no índice único devolve o
// evento que já existe em vez de um erro falso.

const AG = "11111111-1111-4111-8111-111111111111";
const LOJA = "22222222-2222-4222-8222-222222222222";

const estado = vi.hoisted(() => ({
  status: "no_show" as string,
  membro: true as boolean,
  erroMembro: null as null | { message: string },
  evento: null as null | {
    id: string;
    charge_status: string;
    charge_amount?: number;
    charge_percent?: number;
    desfeita_em?: string | null;
    motivo_desfeita?: string | null;
    notes?: string | null;
  },
  // reabertura de falta desfeita: o UPDATE condicional acha a linha?
  reabreAchaLinha: true,
  atualizacoes: [] as Array<Record<string, unknown>>,
  rpcs: [] as Array<{ nome: string; args: unknown }>,
  rpcsAdmin: [] as Array<{ nome: string; args: unknown }>,
  erroGravar: null as null | { message: string },
  retido: 0 as number | null,
  valorMudouVezes: 0,
  respostaDesfazer: { ok: true, ja_desfeita: false, status: "confirmed" } as unknown,
  // o que a releitura do evento devolve depois de uma corrida perdida
  eventoDepoisDaCorrida: null as null | {
    id: string;
    charge_status: string;
    charge_amount?: number;
  },
  erroPolitica: null as null | { message: string },
  politica: { no_show_percent: 50, enabled: true } as null | {
    no_show_percent: number;
    enabled: boolean;
  },
  erroInsert: null as null | { code: string; message: string },
  inseridos: [] as Array<Record<string, unknown>>,
  leiturasDoEvento: 0,
  faltasDaLoja: [] as string[],
  registradas: [] as string[],
  filtros: [] as string[],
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

function consulta(tabela: string) {
  const q: Record<string, unknown> = {};
  const devolve = (v: unknown) => () => Promise.resolve(v);
  for (const m of ["select", "order", "not"]) q[m] = () => q;
  let modo: "leitura" | "update" = "leitura";
  q.update = (valores: Record<string, unknown>) => {
    modo = "update";
    estado.atualizacoes.push({ tabela, ...valores });
    return q;
  };
  q.modo = () => modo;
  q.eq = (coluna: string, valor: unknown) => {
    estado.filtros.push(`${tabela}.${coluna}=${String(valor)}`);
    return q;
  };
  q.gte = (coluna: string) => {
    estado.filtros.push(`${tabela}.${coluna}>=`);
    return q;
  };
  // faltasSemRegistro: a varredura da loja termina no .limit(); os eventos, no .is()
  q.limit = (n: number) => {
    estado.filtros.push(`${tabela}.limit=${n}`);
    return Promise.resolve({
      data: estado.faltasDaLoja.map((id) => ({
        id,
        starts_at: "2026-12-01T15:00:00.000Z",
        client: { name: `cliente-${id.slice(0, 4)}` },
      })),
      error: null,
    });
  };
  q.in = () => q;
  q.is = (coluna: string, valor: unknown) => {
    estado.filtros.push(`${tabela}.${coluna} is ${String(valor)}`);
    return Promise.resolve({
      data: estado.registradas.map((id) => ({ appointment_id: id })),
      error: null,
    });
  };
  if (tabela === "appointments") {
    q.maybeSingle = devolve({ data: { id: AG, shop_id: LOJA, price: 80 }, error: null });
    q.single = devolve({
      data: {
        id: AG,
        shop_id: LOJA,
        client_id: null,
        professional_id: null,
        service_id: null,
        starts_at: "2026-12-02T15:00:00.000Z",
        price: 80,
        status: estado.status,
      },
      error: null,
    });
  }
  if (tabela === "barber_no_show_events") {
    // a leitura (maybeSingle) é montada no from(): conta as leituras entre consultas
    q.insert = (linha: Record<string, unknown>) => {
      estado.inseridos.push(linha);
      return {
        select: () => ({
          single: () =>
            Promise.resolve(
              estado.erroInsert
                ? { data: null, error: estado.erroInsert }
                : { data: { id: "evt-novo" }, error: null },
            ),
        }),
      };
    };
  }
  if (tabela === "barber_cancellation_policies") {
    q.maybeSingle = () =>
      Promise.resolve({
        data: estado.erroPolitica ? null : estado.politica,
        error: estado.erroPolitica,
      });
  }
  return q;
}

vi.mock("@/integrations/supabase/client.server", () => ({
  // uma consulta por from(): a releitura do evento depois da corrida é outro from()
  supabaseAdmin: {
    // brizu_gravar_evento_de_falta simulada com a MESMA regra do banco (a prova SQL
    // e a de concorrência rodam a função de verdade no banco local)
    rpc: async (nome: string, args: Record<string, unknown>) => {
      estado.rpcsAdmin.push({ nome, args });
      if (nome === "brizu_sinal_do_atendimento") return { data: estado.retido, error: null };
      if (estado.erroGravar) return { data: null, error: estado.erroGravar };
      if (estado.valorMudouVezes > 0) {
        estado.valorMudouVezes -= 1;
        return { data: { ok: false, code: "VALOR_MUDOU" }, error: null };
      }
      const evt = estado.evento;
      if (evt && !evt.desfeita_em) {
        return {
          data: {
            ok: true,
            event_id: evt.id,
            ja_registrada: true,
            charge_amount: evt.charge_amount ?? 0,
            charge_percent: evt.charge_percent ?? 0,
          },
          error: null,
        };
      }
      if (estado.status !== "no_show") {
        return { data: { ok: false, code: "NAO_ESTA_EM_FALTA" }, error: null };
      }
      estado.inseridos.push({
        charge_amount: args._charge_amount,
        charge_percent: args._charge_percent,
        service_value: args._service_value,
      });
      return {
        data: {
          ok: true,
          event_id: evt?.id ?? "evt-novo",
          ja_registrada: false,
          charge_amount: args._charge_amount,
          charge_percent: args._charge_percent,
        },
        error: null,
      };
    },
    from: (t: string) => {
      const q = consulta(t);
      if (t === "barber_no_show_events") {
        q.maybeSingle = () => {
          if ((q.modo as () => string)() === "update") {
            return Promise.resolve({
              data: estado.reabreAchaLinha ? { id: estado.evento?.id } : null,
              error: null,
            });
          }
          estado.leiturasDoEvento += 1;
          const evento =
            estado.leiturasDoEvento > 1 && estado.eventoDepoisDaCorrida
              ? estado.eventoDepoisDaCorrida
              : estado.evento;
          return Promise.resolve({ data: evento, error: null });
        };
      }
      return q;
    },
  },
}));

const { recordNoShow, previaDaFalta, faltasSemRegistro, desfazerFalta } =
  await import("@/lib/financeiro/revenue-protection.functions");

type Fn = (a: { data: unknown; context: unknown }) => Promise<Record<string, unknown>>;
const registrar = () =>
  (recordNoShow as unknown as Fn)({
    data: { appointmentId: AG },
    context: {
      userId: "usuario-1",
      supabase: {
        rpc: async () => ({ data: estado.membro, error: estado.erroMembro }),
      },
    },
  });

beforeEach(() => {
  estado.status = "no_show";
  estado.retido = 0;
  estado.membro = true;
  estado.erroMembro = null;
  estado.evento = null;
  estado.eventoDepoisDaCorrida = null;
  estado.erroPolitica = null;
  estado.politica = { no_show_percent: 50, enabled: true };
  estado.erroInsert = null;
  estado.inseridos = [];
  estado.leiturasDoEvento = 0;
  estado.faltasDaLoja = [];
  estado.registradas = [];
  estado.filtros = [];
  estado.reabreAchaLinha = true;
  estado.atualizacoes = [];
  estado.rpcs = [];
  estado.rpcsAdmin = [];
  estado.erroGravar = null;
  estado.valorMudouVezes = 0;
  estado.respostaDesfazer = { ok: true, ja_desfeita: false, status: "confirmed" };
});

describe("desfazerFalta (a regra é do banco: brizu_desfazer_falta)", () => {
  const desfazer = (motivo: string) =>
    (desfazerFalta as unknown as Fn)({
      data: { appointmentId: AG, motivo },
      context: {
        userId: "usuario-1",
        // a SESSÃO do usuário (auth.uid() no banco), não o cliente admin
        supabase: {
          rpc: async (nome: string, args: unknown) => {
            estado.rpcs.push({ nome, args });
            return { data: estado.respostaDesfazer, error: null };
          },
        },
      },
    });

  it("chama a função do banco pela sessão do usuário, com o motivo sem espaços nas pontas", async () => {
    expect(await desfazer("  cliente estava na loja  ")).toEqual(estado.respostaDesfazer);
    expect(estado.rpcs).toEqual([
      {
        nome: "brizu_desfazer_falta",
        args: { _appointment_id: AG, _motivo: "cliente estava na loja" },
      },
    ]);
  });

  it("motivo vazio ou curto é recusado antes de ir ao banco", async () => {
    await expect(desfazer("  ")).rejects.toThrow();
    await expect(desfazer("ok")).rejects.toThrow();
    expect(estado.rpcs).toHaveLength(0);
  });

  it("recusa do banco volta como resposta (a tela explica)", async () => {
    estado.respostaDesfazer = { ok: false, code: "COBRANCA_EM_ANDAMENTO" };
    expect(await desfazer("engano na marcação")).toEqual({
      ok: false,
      code: "COBRANCA_EM_ANDAMENTO",
    });
  });
});

describe("faltasSemRegistro (varredura da loja para o aviso persistente)", () => {
  const AG2 = "33333333-3333-4333-8333-333333333333";
  const ler = () =>
    (faltasSemRegistro as unknown as Fn)({
      data: { shopId: LOJA },
      context: {
        userId: "usuario-1",
        supabase: { rpc: async () => ({ data: estado.membro, error: estado.erroMembro }) },
      },
    });

  it("devolve só as faltas da loja, em no_show, recentes, que não têm evento", async () => {
    estado.faltasDaLoja = [AG, AG2];
    estado.registradas = [AG2];
    const r = await ler();
    expect(r).toMatchObject({ ok: true, truncado: false });
    expect((r.faltas as Array<{ id: string }>).map((f) => f.id)).toEqual([AG]);
    expect(estado.filtros).toEqual(
      expect.arrayContaining([
        `appointments.shop_id=${LOJA}`,
        "appointments.status=no_show",
        "appointments.starts_at>=",
      ]),
    );
  });

  it("quem não é da loja recebe { ok: false } (não é erro de rede)", async () => {
    estado.membro = false;
    expect(await ler()).toEqual({ ok: false, code: "SEM_ACESSO" });
  });

  it("erro ao conferir o acesso é erro (a tela mostra 'não foi possível conferir')", async () => {
    estado.erroMembro = { message: "fora" };
    await expect(ler()).rejects.toThrow(/conferir o acesso/);
  });

  it("sem faltas na janela: nada pendente", async () => {
    expect(await ler()).toEqual({ ok: true, faltas: [], truncado: false });
  });

  it("pede teto + 1 e só marca truncado quando sobra linha (500 exatas não é truncado)", async () => {
    estado.faltasDaLoja = Array.from(
      { length: 500 },
      (_, i) => `44444444-4444-4444-8444-${String(i).padStart(12, "0")}`,
    );
    const r = await ler();
    expect(estado.filtros).toContain("appointments.limit=501");
    expect(r).toMatchObject({ ok: true, truncado: false });
    estado.faltasDaLoja.push("55555555-5555-4555-8555-555555555555");
    const r2 = await ler();
    expect(r2).toMatchObject({ ok: true, truncado: true });
    expect((r2.faltas as unknown[]).length).toBe(500);
  });

  it("evento DESFEITO não conta como registro (falta marcada de novo aparece)", async () => {
    estado.faltasDaLoja = [AG];
    await ler();
    expect(estado.filtros).toContain("barber_no_show_events.desfeita_em is null");
  });
});

describe("recordNoShow (servidor decide e grava a cobrança da falta)", () => {
  it("atendimento em falta: grava o evento com o valor calculado no servidor", async () => {
    const r = await registrar();
    expect(r).toEqual({ ok: true, eventId: "evt-novo", chargeAmount: 40, chargePercent: 50 });
    expect(estado.inseridos).toHaveLength(1);
    expect(estado.inseridos[0]).toMatchObject({ charge_amount: 40, charge_percent: 50 });
  });

  it.each(["pending", "confirmed", "completed", "canceled"])(
    "atendimento em '%s' (chamada direta, sem trocar o status) é recusado e nada é gravado",
    async (status) => {
      estado.status = status;
      // recusa PERMANENTE com código (a tela não oferece "tentar de novo")
      expect(await registrar()).toEqual({ ok: false, code: "NAO_ESTA_EM_FALTA" });
      expect(estado.inseridos).toHaveLength(0);
    },
  );

  it("erro ao LER a política não vira falta de valor zero: falha e nada é gravado", async () => {
    estado.erroPolitica = { message: "timeout" };
    await expect(registrar()).rejects.toThrow(/política de faltas/);
    expect(estado.inseridos).toHaveLength(0);
  });

  it("política ausente (sem erro) continua sendo falta sem cobrança", async () => {
    estado.politica = null;
    const r = await registrar();
    expect(r).toMatchObject({ ok: true, chargeAmount: 0, chargePercent: 0 });
    expect(estado.inseridos[0]).toMatchObject({ charge_amount: 0, charge_percent: 0 });
  });

  it("falta já registrada: devolve o evento e o valor GRAVADO que o banco informa", async () => {
    estado.evento = {
      id: "evt-velho",
      charge_status: "registered",
      charge_amount: 37.5,
      charge_percent: 50,
    };
    const r = await registrar();
    expect(r).toEqual({
      ok: true,
      eventId: "evt-velho",
      alreadyRegistered: true,
      chargeAmount: 37.5,
      chargePercent: 50,
    });
    expect(estado.inseridos).toHaveLength(0);
  });

  it("não soma +1 no contador do cliente (o gatilho do banco recalcula pelos status)", async () => {
    await registrar();
    expect(estado.atualizacoes.filter((u) => u.tabela === "clients")).toHaveLength(0);
  });

  it("grava pela função do banco (com trava), mandando o valor decidido aqui", async () => {
    await registrar();
    expect(estado.rpcsAdmin).toEqual([
      {
        nome: "brizu_gravar_evento_de_falta",
        args: {
          _appointment_id: AG,
          _service_value: 80,
          _charge_percent: 50,
          _charge_amount: 40,
          _reason: undefined,
        },
      },
    ]);
  });

  it("preço ou política mudou no meio (VALOR_MUDOU): relê e grava com o valor de agora", async () => {
    estado.valorMudouVezes = 1;
    const r = await registrar();
    expect(r).toEqual({ ok: true, eventId: "evt-novo", chargeAmount: 40, chargePercent: 50 });
    expect(estado.rpcsAdmin).toHaveLength(2);
  });

  it("valor mudando sem parar: desiste depois de 3 tentativas com erro (aviso fica na tela)", async () => {
    estado.valorMudouVezes = 5;
    await expect(registrar()).rejects.toThrow(/valor da falta mudou/);
    expect(estado.rpcsAdmin).toHaveLength(3);
    expect(estado.inseridos).toHaveLength(0);
  });

  it("erro da função do banco é erro (a tela mantém o aviso de registrar de novo)", async () => {
    estado.erroGravar = { message: "rede" };
    await expect(registrar()).rejects.toThrow(/registrar a falta/);
  });

  it("quem não é da loja é recusado; erro ao conferir o acesso também", async () => {
    estado.membro = false;
    await expect(registrar()).rejects.toThrow(/forbidden/);
    estado.membro = true;
    estado.erroMembro = { message: "fora" };
    await expect(registrar()).rejects.toThrow(/conferir o acesso/);
    expect(estado.inseridos).toHaveLength(0);
  });
});

describe("previaDaFalta: a conta com o valor já pago online", () => {
  const ver = () =>
    (previaDaFalta as unknown as Fn)({
      data: { shopId: LOJA, appointmentId: AG },
      context: {
        userId: "usuario-1",
        supabase: { rpc: async () => ({ data: true, error: null }) },
      },
    });

  it.each([
    ["sem sinal", 0, 0, 40],
    ["o sinal cobre parte", 1550, 15.5, 24.5],
    ["o sinal cobre tudo", 5000, 50, 0],
  ])("%s", async (_caso, centavos, retido, amount) => {
    estado.retido = centavos;
    expect(await ver()).toMatchObject({ ok: true, percent: 50, valor: 40, retido, amount });
    expect(estado.rpcsAdmin).toContainEqual({
      nome: "brizu_sinal_do_atendimento",
      args: { _appointment_id: AG },
    });
  });

  it("sem conseguir ler o pago online, não inventa zero", async () => {
    estado.retido = null;
    await expect(ver()).rejects.toThrow("Não foi possível ler o valor pago online.");
  });
});
