/**
 * Quantas idas SEQUENCIAIS ao banco a consulta pública de horários faz (G0
 * hidratação, fatia 4). Cada consulta registra quantas respostas já tinham
 * chegado quando ela saiu: consultas da mesma rodada saem antes de qualquer
 * resposta da rodada, então rodadas = valores distintos.
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

type Linha = Record<string, unknown>;
const estado = vi.hoisted(() => ({
  respondidas: 0,
  saidas: [] as Array<{ alvo: string; respondidasAntes: number }>,
  dados: {} as Record<string, unknown>,
  /** alvos cuja leitura LANÇA (rede caída), em vez de devolver error */
  lancam: new Set<string>(),
}));

function consulta(alvo: string) {
  estado.saidas.push({ alvo, respondidasAntes: estado.respondidas });
  const resultado = { data: estado.dados[alvo] ?? [], error: null };
  if (estado.lancam.has(alvo)) {
    const falha = () => ({ then: lancar() });
    const encadeadoQueLanca: Record<string, unknown> = {};
    for (const m of ["select", "eq", "in", "gt", "gte", "lt", "not", "neq", "abortSignal"]) {
      encadeadoQueLanca[m] = () => encadeadoQueLanca;
    }
    encadeadoQueLanca.maybeSingle = falha;
    encadeadoQueLanca.then = lancar();
    return encadeadoQueLanca;
  }
  const encadeado: Record<string, unknown> = {};
  for (const m of ["select", "eq", "in", "gt", "gte", "lt", "not", "neq", "abortSignal"]) {
    encadeado[m] = () => encadeado;
  }
  encadeado.maybeSingle = () => {
    const unica = Array.isArray(resultado.data) ? (resultado.data[0] ?? null) : resultado.data;
    return { then: responder({ data: unica, error: null }) };
  };
  encadeado.then = responder(resultado);
  return encadeado;
}
function lancar() {
  return (ok: (v: unknown) => unknown, falha?: (e: unknown) => unknown) =>
    new Promise((r) => setTimeout(r, 1))
      .then(() => {
        estado.respondidas += 1;
        throw new Error("rede caída");
      })
      .then(ok, falha);
}
function responder(resultado: unknown) {
  return (ok: (v: unknown) => unknown, falha?: (e: unknown) => unknown) =>
    new Promise((r) => setTimeout(r, 1))
      .then(() => {
        estado.respondidas += 1;
        return resultado;
      })
      .then(ok, falha);
}

vi.mock("@/integrations/supabase/client.server", () => ({
  supabaseAdmin: {
    from: (tabela: string) => consulta(tabela),
    rpc: (nome: string) => consulta(`rpc:${nome}`),
  },
}));

const handlers: Array<(a: { data: unknown }) => Promise<unknown>> = [];
vi.mock("@tanstack/react-start", () => {
  const construtor = () => {
    const c: Record<string, unknown> = {};
    c.middleware = () => c;
    c.validator = () => c;
    c.handler = (h: (a: { data: unknown }) => Promise<unknown>) => {
      handlers.push(h);
      return c;
    };
    return c;
  };
  const middleware = () => {
    const m: Record<string, unknown> = {};
    m.server = () => m;
    m.client = () => m;
    m.middleware = () => m;
    return m;
  };
  return { createServerFn: construtor, createMiddleware: middleware };
});

const DATE = "2026-07-04"; // sábado, weekday 6
const rodadas = () => new Set(estado.saidas.map((s) => s.respondidasAntes)).size;
const alvos = () => estado.saidas.map((s) => s.alvo);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-07-01T00:00:00-03:00"));
  estado.respondidas = 0;
  estado.saidas = [];
  estado.lancam = new Set();
  estado.dados = {
    shops: [
      {
        timezone: "America/Sao_Paulo",
        business_type: "barbearia",
        marketplace_visible: true,
        plan_status: "active",
        bookings_enabled: true,
      },
    ],
    "rpc:dz23_shop_ready_for_booking": true,
    "rpc:list_public_booking_professionals": [{ id: "p1" }],
    public_services: [{ id: "sv1", shop_id: "s1", duration_minutes: 30 }],
    services: [{ id: "sv1", duration_minutes: 30 }],
    business_hours: [{ weekday: 6, opens_at: "09:00", closes_at: "12:00", closed: false } as Linha],
    professionals: [{ id: "p1", name: "Ana" }],
    professional_services: [{ professional_id: "p1" }],
  };
});

describe("motor de horários: idas ao banco", () => {
  const motor = () => import("@/lib/availability.server").then((m) => m.computeShopAvailability);

  it("com o fuso da loja e um profissional: uma rodada só, e calcula os horários", async () => {
    const compute = await motor();
    const out = await compute({
      shopId: "s1",
      dateISO: DATE,
      professionalId: "p1",
      durationMinutes: 30,
      fusoDaLoja: "America/Sao_Paulo",
    });
    expect(out.slots.length).toBeGreaterThan(0);
    expect(alvos()).not.toContain("shops");
    expect(alvos()).toEqual(expect.arrayContaining(["appointment_holds", "calendar_busy_blocks"]));
    expect(rodadas()).toBe(1);
  });

  it("com serviço: o vínculo profissional-serviço corre na MESMA rodada (nenhuma a mais)", async () => {
    const compute = await motor();
    const out = await compute({
      shopId: "s1",
      dateISO: DATE,
      professionalId: "p1",
      serviceId: "sv1",
      fusoDaLoja: "America/Sao_Paulo",
    });
    expect(out.slots.length).toBeGreaterThan(0);
    const vinculo = estado.saidas.find((s) => s.alvo === "professional_services")!;
    expect(vinculo.respondidasAntes).toBe(0);
    expect(rodadas()).toBe(1);
  });

  it("sem o fuso, lê a loja antes (uma rodada a mais), mesmo resultado", async () => {
    const compute = await motor();
    const out = await compute({
      shopId: "s1",
      dateISO: DATE,
      professionalId: "p1",
      durationMinutes: 30,
    });
    expect(out.slots.length).toBeGreaterThan(0);
    expect(estado.saidas[0]!.alvo).toBe("shops");
    expect(rodadas()).toBe(2);
  });

  it("sem profissional: as travas esperam a lista de ativos (duas rodadas)", async () => {
    const compute = await motor();
    const out = await compute({
      shopId: "s1",
      dateISO: DATE,
      durationMinutes: 30,
      fusoDaLoja: "America/Sao_Paulo",
    });
    expect(out.slots.length).toBeGreaterThan(0);
    const holds = estado.saidas.find((s) => s.alvo === "appointment_holds")!;
    const pros = estado.saidas.find((s) => s.alvo === "professionals")!;
    expect(holds.respondidasAntes).toBeGreaterThan(pros.respondidasAntes);
    expect(rodadas()).toBe(2);
  });

  it("fuso passado inválido ou vazio: falha sem consultar nada", async () => {
    const compute = await motor();
    for (const fusoDaLoja of ["Terra/Media", "", null]) {
      estado.saidas = [];
      const out = await compute({ shopId: "s1", dateISO: DATE, durationMinutes: 30, fusoDaLoja });
      expect(out).toEqual({ slots: [], notes: ["shop_timezone_invalid"] });
      expect(estado.saidas).toEqual([]);
    }
  });

  it("travas adiantadas que LANÇAM: erro de dependência, nunca exceção", async () => {
    const compute = await motor();
    for (const alvo of ["appointment_holds", "calendar_busy_blocks"]) {
      estado.lancam = new Set([alvo]);
      const out = await compute({
        shopId: "s1",
        dateISO: DATE,
        professionalId: "p1",
        durationMinutes: 30,
        fusoDaLoja: "America/Sao_Paulo",
      });
      expect(out).toEqual({ slots: [], notes: ["availability_dependency_error"] });
    }
  });

  it("travas que LANÇAM depois de uma saída antecipada: sem rejeição solta", async () => {
    const soltas: unknown[] = [];
    const ouvir = (e: unknown) => soltas.push(e);
    process.on("unhandledRejection", ouvir);
    try {
      estado.lancam = new Set(["appointment_holds"]);
      const compute = await motor();
      const out = await compute({
        shopId: "s1",
        dateISO: DATE,
        professionalId: "p9",
        durationMinutes: 30,
        fusoDaLoja: "America/Sao_Paulo",
      });
      expect(out.notes).toEqual(["professional_not_found"]);
      await new Promise((r) => setTimeout(r, 20));
      expect(soltas).toEqual([]);
    } finally {
      process.off("unhandledRejection", ouvir);
    }
  });

  it("profissional pedido que não está ativo: professional_not_found, como antes", async () => {
    const compute = await motor();
    const out = await compute({
      shopId: "s1",
      dateISO: DATE,
      professionalId: "p9",
      durationMinutes: 30,
      fusoDaLoja: "America/Sao_Paulo",
    });
    expect(out).toEqual({ slots: [], notes: ["professional_not_found"] });
  });
});

describe("consulta pública (getPublicAvailability): idas ao banco", () => {
  const pedido = {
    shopId: "00000000-0000-4000-8000-000000000001",
    dateISO: DATE,
    professionalId: "p1",
    serviceId: "sv1",
  };
  // a importação puxa o middleware de autenticação e demora: fora do prazo de cada teste
  beforeAll(async () => {
    await import("@/lib/availability.functions");
  }, 60_000);
  function consultar(data: unknown) {
    return handlers[0]!({ data }) as Promise<{ slots: unknown[]; estado: string }>;
  }

  it("checagens e elegibilidade numa rodada, motor na seguinte: duas no total", async () => {
    const out = await consultar(pedido);
    expect(out.estado).toBe("com_horarios");
    const primeira = estado.saidas.filter((s) => s.respondidasAntes === 0).map((s) => s.alvo);
    expect(primeira).toEqual(
      expect.arrayContaining([
        "shops",
        "rpc:dz23_shop_ready_for_booking",
        "public_services",
        "rpc:list_public_booking_professionals",
      ]),
    );
    // a loja é lida uma vez só (o fuso vem dessa leitura)
    expect(alvos().filter((a) => a === "shops")).toHaveLength(1);
    expect(rodadas()).toBe(2);
  });

  it("profissional fora da lista elegível: indisponível, sem chamar o motor", async () => {
    estado.dados["rpc:list_public_booking_professionals"] = [{ id: "outro" }];
    const out = await consultar(pedido);
    expect(out.slots).toEqual([]);
    expect(out.estado).toBe("falha");
    expect(alvos()).not.toContain("business_hours");
  });

  it("elegibilidade que LANÇA: indisponível (loja ok ou reprovada), nunca exceção", async () => {
    estado.lancam = new Set(["rpc:list_public_booking_professionals"]);
    expect((await consultar(pedido)).estado).toBe("falha");
    estado.dados.shops = [{ ...(estado.dados.shops as Linha[])[0], plan_status: "canceled" }];
    expect((await consultar(pedido)).estado).toBe("falha");
    expect(alvos()).not.toContain("business_hours");
  });

  it("loja que não passa nas checagens: indisponível, mesmo com elegibilidade ok", async () => {
    estado.dados.shops = [{ ...(estado.dados.shops as Linha[])[0], bookings_enabled: false }];
    const out = await consultar(pedido);
    expect(out.estado).toBe("falha");
    expect(alvos()).not.toContain("business_hours");
  });
});
