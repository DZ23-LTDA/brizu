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
  },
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
vi.mock("@/integrations/supabase/auth-middleware", () => ({ requireSupabaseAuth: {} }));
vi.mock("@/lib/logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

function consulta(tabela: string) {
  const q: Record<string, unknown> = {};
  const devolve = (v: unknown) => () => Promise.resolve(v);
  for (const m of ["select", "update", "order"]) q[m] = () => q;
  q.eq = (coluna: string, valor: unknown) => {
    estado.filtros.push(`${tabela}.${coluna}=${String(valor)}`);
    return q;
  };
  q.gte = (coluna: string) => {
    estado.filtros.push(`${tabela}.${coluna}>=`);
    return q;
  };
  // faltasSemRegistro: a varredura da loja termina no .limit(); os eventos, no .in()
  q.limit = () =>
    Promise.resolve({
      data: estado.faltasDaLoja.map((id) => ({
        id,
        starts_at: "2026-12-01T15:00:00.000Z",
        client: { name: `cliente-${id.slice(0, 4)}` },
      })),
      error: null,
    });
  q.in = () =>
    Promise.resolve({
      data: estado.registradas.map((id) => ({ appointment_id: id })),
      error: null,
    });
  if (tabela === "appointments") {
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
    from: (t: string) => {
      const q = consulta(t);
      if (t === "barber_no_show_events") {
        q.maybeSingle = () => {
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

const { recordNoShow, faltasSemRegistro } = await import("@/lib/revenue-protection.functions");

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
});

describe("recordNoShow (servidor decide e grava a cobrança da falta)", () => {
  it("atendimento em falta: grava o evento com o valor calculado no servidor", async () => {
    const r = await registrar();
    expect(r).toMatchObject({ ok: true, eventId: "evt-novo", chargeAmount: 40, chargePercent: 50 });
    expect(estado.inseridos).toHaveLength(1);
    expect(estado.inseridos[0]).toMatchObject({
      charge_status: "registered",
      charge_amount: 40,
      charge_percent: 50,
    });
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
    expect(estado.inseridos[0]).toMatchObject({ charge_amount: 0 });
  });

  it("falta já registrada devolve o mesmo evento COM o valor gravado, sem gravar outro", async () => {
    estado.evento = {
      id: "evt-velho",
      charge_status: "registered",
      charge_amount: 37.5,
      charge_percent: 50,
    };
    const r = await registrar();
    expect(r).toMatchObject({
      ok: true,
      eventId: "evt-velho",
      alreadyRegistered: true,
      chargeAmount: 37.5,
      chargePercent: 50,
    });
    expect(estado.inseridos).toHaveLength(0);
  });

  it("falta já registrada cujo atendimento mudou de status responde 'já registrada', não erro", async () => {
    estado.evento = { id: "evt-velho", charge_status: "registered" };
    estado.status = "confirmed";
    const r = await registrar();
    expect(r).toMatchObject({ ok: true, eventId: "evt-velho", alreadyRegistered: true });
    expect(estado.inseridos).toHaveLength(0);
  });

  it("corrida perdida no índice único (23505) devolve o evento que venceu, não erro", async () => {
    estado.erroInsert = { code: "23505", message: "duplicate key" };
    estado.eventoDepoisDaCorrida = {
      id: "evt-vencedor",
      charge_status: "registered",
      charge_amount: 40,
    };
    const r = await registrar();
    expect(r).toMatchObject({
      ok: true,
      eventId: "evt-vencedor",
      alreadyRegistered: true,
      chargeAmount: 40,
    });
  });

  it("outro erro no INSERT continua sendo erro", async () => {
    estado.erroInsert = { code: "23514", message: "check" };
    await expect(registrar()).rejects.toMatchObject({ code: "23514" });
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
