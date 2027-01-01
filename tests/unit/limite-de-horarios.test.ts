import { beforeEach, describe, expect, it, vi } from "vitest";

// A consulta pública de horários tem limite por IP e loja (G6 item 9, abuso e
// custo). Aqui roda o handler de verdade: barrado, sai 429, o cálculo da agenda não
// acontece e a resposta nunca diz "sem horários". Contador quebrado, a consulta
// responde (falha aberta) e o erro vai para o log.

const LOJA = "aaaaaaaa-1111-4111-8111-111111111111";

const estado = vi.hoisted(() => ({
  ip: "203.0.113.7",
  chaves: [] as Array<{ chave: string; teto: number; janela: number }>,
  negar: null as null | { chave: RegExp; count: number; retryAfter?: number },
  calculos: 0,
  status: [] as number[],
  contador: "ok" as "ok" | "lanca",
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
      handler: (h: (a: { data: unknown }) => unknown) => async (a: { data: unknown }) =>
        h({ data: validar(a.data) }),
    };
    return b;
  },
}));
vi.mock("@tanstack/react-start/server", () => ({
  getRequest: () => ({}),
  setResponseStatus: (s: number) => estado.status.push(s),
}));
vi.mock("@/integrations/supabase/auth-middleware", () => ({ requireSupabaseAuth: {} }));
vi.mock("@/lib/infra/logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
vi.mock("@/lib/infra/rate-limit.server", () => ({
  getClientIp: () => estado.ip,
  checkRateLimit: async (chave: string, teto: number, janela: number) => {
    estado.chaves.push({ chave, teto, janela });
    if (estado.contador === "lanca") throw new Error("contador quebrado");
    return estado.negar?.chave.test(chave)
      ? { allowed: false, count: estado.negar.count, retryAfter: estado.negar.retryAfter ?? 120 }
      : { allowed: true, count: 1, retryAfter: 0 };
  },
}));
vi.mock("@/integrations/supabase/client.server", () => {
  const loja = {
    business_type: "barbearia",
    marketplace_visible: true,
    plan_status: "active",
    bookings_enabled: true,
  };
  const q: Record<string, unknown> = {};
  for (const m of ["select", "eq"]) q[m] = () => q;
  q.maybeSingle = async () => ({ data: loja, error: null });
  return {
    supabaseAdmin: { from: () => q, rpc: async () => ({ data: true, error: null }) },
  };
});
vi.mock("@/lib/availability.server", () => ({
  computeShopAvailability: async () => {
    estado.calculos += 1;
    return { slots: [], notes: ["fully_booked"] };
  },
}));

const { getPublicAvailability } = await import("@/lib/availability.functions");
const { logger } = await import("@/lib/infra/logger");
const { MAXIMO_DE_BARRADOS, redeDoIp } =
  await import("@/lib/agenda/expediente/limite-de-horarios.server");

const consultar = (shopId = LOJA) =>
  getPublicAvailability({ data: { shopId, dateISO: "2026-12-20" } });

// os barrados ficam na memória do processo até a janela acabar: cada teste
// começa uma hora depois do anterior
let relogio = new Date("2026-12-17T12:00:00Z").getTime();
beforeEach(() => {
  relogio += 3_600_000;
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(relogio);
  estado.ip = "203.0.113.7";
  estado.chaves = [];
  estado.negar = null;
  estado.calculos = 0;
  estado.status = [];
  estado.contador = "ok";
  vi.mocked(logger.warn).mockClear();
  vi.mocked(logger.error).mockClear();
});

describe("limite da consulta pública de horários", () => {
  it("cliente normal: conta por IP e loja e por IP, e calcula a agenda", async () => {
    const res = await consultar();
    expect(res.estado).toBe("sem_horarios");
    expect(estado.calculos).toBe(1);
    expect(estado.status).toEqual([]);
    expect(logger.error).not.toHaveBeenCalled();
    expect(estado.chaves).toEqual([
      { chave: `horarios:${LOJA}:203.0.113.7`, teto: 600, janela: 300 },
      { chave: "horarios:203.0.113.7", teto: 1800, janela: 300 },
    ]);
  });

  it.each([
    ["da loja", new RegExp(`^horarios:${LOJA}:`), 601],
    ["do IP inteiro", /^horarios:203\.0\.113\.7$/, 1801],
  ])(
    "estourou o teto %s: 429 com a mensagem de espera, sem calcular a agenda",
    async (_, chave, count) => {
      estado.negar = { chave, count };
      const res = await consultar();
      expect(res).toEqual({ slots: [], notes: ["too_many_requests"], estado: "falha" });
      expect(estado.status).toEqual([429]);
      expect(estado.calculos).toBe(0);
    },
  );

  it("já barrado: o próximo pedido não vai ao contador nem lê a loja, até a janela acabar", async () => {
    estado.negar = { chave: /./, count: 601 };
    await consultar();
    estado.negar = null;
    estado.chaves = [];
    const res = await consultar();
    expect(res.notes).toEqual(["too_many_requests"]);
    expect(estado.chaves).toEqual([]);
    expect(estado.status).toEqual([429, 429]);
    vi.setSystemTime(Date.now() + 121_000);
    expect((await consultar()).estado).toBe("sem_horarios");
    expect(estado.chaves).toHaveLength(2);
  });

  it("cache cheio: o novo barrado entra, e só o mais antigo volta ao contador", async () => {
    estado.negar = { chave: /./, count: 601 };
    await consultar(); // o mais antigo
    // cada IP novo guarda dois bloqueios: passa do máximo
    for (let i = 0; i <= MAXIMO_DE_BARRADOS / 2; i++) {
      estado.ip = `10.${i >> 8}.${i & 255}.1`;
      await consultar();
    }
    const ultimo = estado.ip;
    estado.negar = null;
    estado.chaves = [];
    expect((await consultar()).notes).toEqual(["too_many_requests"]);
    expect(estado.chaves).toEqual([]);
    expect(ultimo).not.toBe("203.0.113.7");
    estado.ip = "203.0.113.7";
    await consultar();
    expect(estado.chaves).toHaveLength(2);
  }, 60_000);

  it("cabeçalho vazio conta como sem IP, não como um balde da loja", async () => {
    estado.ip = "";
    await consultar();
    expect(estado.chaves.map((c) => c.chave)).toEqual(["horarios:ip-desconhecido"]);
  });

  it("só o primeiro excesso da janela vai para o log", async () => {
    const chave = new RegExp(`^horarios:${LOJA}:`);
    estado.negar = { chave, count: 601 };
    await consultar();
    // passada a janela local, o pedido volta ao contador, que ainda nega
    vi.setSystemTime(Date.now() + 121_000);
    estado.negar = { chave, count: 602 };
    await consultar();
    expect(logger.warn).toHaveBeenCalledTimes(1);
  });

  const SEM_CONTADOR = "[horarios] contador do limite indisponível; consulta liberada";

  it.each([
    [
      "responde com erro (contagem zero)",
      () => (estado.negar = { chave: /./, count: 0 }) as unknown,
    ],
    ["lança", () => (estado.contador = "lanca") as unknown],
  ])("contador %s: a consulta responde e o log registra, sem IP", async (_, quebrar) => {
    quebrar();
    const res = await consultar();
    expect(res.estado).toBe("sem_horarios");
    expect(estado.calculos).toBe(1);
    expect(estado.status).toEqual([]);
    expect(logger.error).toHaveBeenCalledWith(SEM_CONTADOR);
    expect(JSON.stringify(vi.mocked(logger.error).mock.calls)).not.toContain(estado.ip);
  });

  it("IPv6: endereços do mesmo /64 dividem o balde; outro /64 não", async () => {
    for (const ip of [
      "2001:db8:aa:1::1",
      "2001:0DB8:00aa:0001:ffff:ffff:ffff:fffe",
      "2001:db8:aa:2::1",
    ]) {
      estado.ip = ip;
      await consultar();
    }
    const porIp = estado.chaves.filter((c) => c.teto === 1800).map((c) => c.chave);
    expect(porIp).toEqual([
      "horarios:2001:db8:aa:1::/64",
      "horarios:2001:db8:aa:1::/64",
      "horarios:2001:db8:aa:2::/64",
    ]);
  });

  it.each([
    ["203.0.113.7", "203.0.113.7"],
    ["::ffff:203.0.113.7", "203.0.113.7"],
    ["[2001:db8::5]", "2001:db8:0:0::/64"],
    ["::1", "0:0:0:0::/64"],
    ["fe80::1%eth0", "fe80:0:0:0::/64"],
  ])("rede de %s é %s", (ip, rede) => {
    expect(redeDoIp(ip)).toBe(rede);
  });

  it("uuid em maiúsculas cai no mesmo balde", async () => {
    await consultar(LOJA.toUpperCase());
    expect(estado.chaves[0]!.chave).toBe(`horarios:${LOJA}:203.0.113.7`);
  });

  it("sem IP: um balde só, que trocar o id da loja não multiplica", async () => {
    estado.ip = "unknown";
    await consultar();
    await consultar("bbbbbbbb-2222-4222-8222-222222222222");
    expect(estado.chaves).toEqual([
      { chave: "horarios:ip-desconhecido", teto: 3000, janela: 300 },
      { chave: "horarios:ip-desconhecido", teto: 3000, janela: 300 },
    ]);
    // o contador simulado responde 1: o aviso de proxy sai
    expect(logger.warn).toHaveBeenCalledWith(
      "[horarios] pedido sem IP do cliente; conferir o proxy",
    );
  });
});
