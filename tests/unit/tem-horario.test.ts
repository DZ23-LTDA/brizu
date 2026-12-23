import { describe, expect, it, vi } from "vitest";

import { diaNaJanela, normalizarServico } from "@/lib/loja/tem-horario";
import {
  criarConsultaTemHorario,
  FICHAS_POR_SEGUNDO,
  FOLGA_DE_FICHAS,
  LEITURAS_AO_MESMO_TEMPO,
  MAXIMO_NO_CACHE,
  TETO_EM_ANDAMENTO,
  TRABALHOS_AO_MESMO_TEMPO,
  type Dependencias,
  type LojaLida,
  type ServicoLido,
} from "@/lib/loja/tem-horario.server";
import {
  atenderPedido,
  entradaTemHorario,
  recusadoPeloLimiteDaVitrine,
  TETO_GLOBAL,
  TETO_POR_REDE,
  TETO_SEM_IP,
} from "@/lib/loja/tem-horario.functions";

// 2026-12-23 12:00 em São Paulo (15:00 UTC)
const AGORA = Date.UTC(2026, 11, 23, 15, 0, 0);
const HOJE = "2026-12-23";
const A = "11111111-1111-4111-8111-111111111111";
const B = "22222222-2222-4222-8222-222222222222";
const INVENTADA = "99999999-9999-4999-8999-999999999999";

function loja(id: string, extra: Partial<LojaLida> = {}): LojaLida {
  return {
    id,
    business_type: "barbearia",
    marketplace_visible: true,
    plan_status: "active",
    bookings_enabled: true,
    timezone: "America/Sao_Paulo",
    ...extra,
  };
}

function servico(id: string, shop: string, duracao: number, name = "Corte"): ServicoLido {
  return { id, shop_id: shop, duration_minutes: duracao, name };
}

function montar(over: Partial<Dependencias> = {}) {
  let agora = AGORA;
  const horarios: Record<string, string | null> = { "s-a": "15:30", "s-b": "09:00" };
  const deps: Dependencias = {
    lerLojas: vi.fn(async (ids: string[]) => [loja(A), loja(B)].filter((l) => ids.includes(l.id))),
    lojaPronta: vi.fn(async () => true),
    daVertical: (bt) => bt === "barbearia",
    lerServicos: vi.fn(async (id: string) =>
      [servico("s-a", A, 30), servico("s-b", B, 30)].filter((s) => s.shop_id === id),
    ),
    primeiroHorario: vi.fn(async ({ serviceId }) => horarios[serviceId] ?? null),
    agora: () => agora,
    ...over,
  };
  return {
    deps,
    consulta: criarConsultaTemHorario(deps),
    avancar: (ms: number) => {
      agora += ms;
    },
  };
}

describe("tem horário: o que a resposta leva", () => {
  it("por loja só { shopId, tem, primeiro }, na ordem pedida; nada de profissional nem grade", async () => {
    const { consulta } = montar();
    const r = await consulta.consultar({ shopIds: [B, A], servico: "corte", dia: HOJE });
    expect(r).toEqual([
      { shopId: B, tem: true, primeiro: "09:00" },
      { shopId: A, tem: true, primeiro: "15:30" },
    ]);
    for (const item of r) expect(Object.keys(item).sort()).toEqual(["primeiro", "shopId", "tem"]);
  });

  it("o primeiro é o mais cedo entre os serviços com o nome (no máximo 3, os mais curtos)", async () => {
    const servicos = [
      servico("longo", A, 90, "Corte e barba"),
      servico("s1", A, 30, "Corte"),
      servico("s2", A, 45, "Corte infantil"),
      servico("s3", A, 60, "Corte navalhado"),
    ];
    const horarios: Record<string, string> = {
      longo: "08:00",
      s1: "11:00",
      s2: "10:15",
      s3: "12:00",
    };
    const { consulta, deps } = montar({
      lerServicos: vi.fn(async () => servicos),
      primeiroHorario: vi.fn(async ({ serviceId }) => horarios[serviceId] ?? null),
    });
    const r = await consulta.consultar({ shopIds: [A], servico: "corte", dia: HOJE });
    // o de 90 min fica de fora (4º mais longo): 08:00 não aparece
    expect(r[0]).toEqual({ shopId: A, tem: true, primeiro: "10:15" });
    expect(deps.primeiroHorario).toHaveBeenCalledTimes(3);
  });

  it("serviço que a loja não tem: sem horário e o motor nem roda", async () => {
    const { consulta, deps } = montar({ lerServicos: vi.fn(async () => []) });
    const r = await consulta.consultar({ shopIds: [A], servico: "escova", dia: HOJE });
    expect(r).toEqual([{ shopId: A, tem: false, primeiro: null }]);
    expect(deps.primeiroHorario).not.toHaveBeenCalled();
  });
});

describe("tem horário: só loja que a vitrine pode agendar", () => {
  it.each([
    ["oculta", { marketplace_visible: false }],
    ["sem plano ativo", { plan_status: "canceled" }],
    ["sem agendamento", { bookings_enabled: false }],
    ["de outra vertical", { business_type: "estetica" }],
  ])("loja %s: sem horário, sem motor", async (_nome, extra) => {
    const { consulta, deps } = montar({ lerLojas: vi.fn(async () => [loja(A, extra)]) });
    const r = await consulta.consultar({ shopIds: [A], servico: "corte", dia: HOJE });
    expect(r).toEqual([{ shopId: A, tem: false, primeiro: null }]);
    expect(deps.primeiroHorario).not.toHaveBeenCalled();
  });

  it("loja não pronta para agendar: sem horário, sem motor", async () => {
    const { consulta, deps } = montar({ lojaPronta: vi.fn(async () => false) });
    const r = await consulta.consultar({ shopIds: [A], servico: "corte", dia: HOJE });
    expect(r[0]!.tem).toBe(false);
    expect(deps.primeiroHorario).not.toHaveBeenCalled();
  });
});

describe("tem horário: aceite do robô (abuso e custo)", () => {
  it("mais de 24 lojas, id que não é uuid, serviço vazio ou dia mal escrito: recusado na entrada", () => {
    const ids = Array.from(
      { length: 25 },
      (_, i) => `${String(i).padStart(8, "0")}-1111-4111-8111-111111111111`,
    );
    expect(() => entradaTemHorario.parse({ shopIds: ids, servico: "corte", dia: HOJE })).toThrow();
    expect(() =>
      entradaTemHorario.parse({ shopIds: ["x"], servico: "corte", dia: HOJE }),
    ).toThrow();
    expect(() => entradaTemHorario.parse({ shopIds: [A], servico: "  ", dia: HOJE })).toThrow();
    expect(() =>
      entradaTemHorario.parse({ shopIds: [A], servico: "corte", dia: "23/12/2026" }),
    ).toThrow();
    expect(
      entradaTemHorario.parse({ shopIds: ids.slice(0, 24), servico: "corte", dia: HOJE }).shopIds,
    ).toHaveLength(24);
  });

  it("dia fora de hoje..hoje+30 é recusado antes de qualquer leitura", async () => {
    const { consulta, deps } = montar();
    await expect(
      consulta.consultar({ shopIds: [A], servico: "corte", dia: "2026-12-22" }),
    ).rejects.toThrow("dia_invalido");
    await expect(
      consulta.consultar({ shopIds: [A], servico: "corte", dia: "2027-01-23" }),
    ).rejects.toThrow("dia_invalido");
    await expect(
      consulta.consultar({ shopIds: [A], servico: "corte", dia: "2026-02-31" }),
    ).rejects.toThrow("dia_invalido");
    expect(deps.lerLojas).not.toHaveBeenCalled();
    expect(diaNaJanela("2027-01-22", AGORA)).toBe(true);
  });

  it("id inventado responde igual a loja sem horário e não ocupa o cache", async () => {
    const { consulta, deps } = montar();
    const r = await consulta.consultar({ shopIds: [INVENTADA, A], servico: "corte", dia: HOJE });
    expect(r[0]).toEqual({ shopId: INVENTADA, tem: false, primeiro: null });
    expect(consulta.tamanhoDoCache()).toBe(1); // só a A
    // pedir de novo a inventada volta ao banco (não há "não existe" guardado para o robô encher)
    await consulta.consultar({ shopIds: [INVENTADA], servico: "corte", dia: HOJE });
    expect(deps.lerLojas).toHaveBeenLastCalledWith([INVENTADA]);
    expect(consulta.tamanhoDoCache()).toBe(1);
  });

  it("o mesmo id em maiúsculas ou repetido conta uma vez", async () => {
    const { consulta, deps } = montar();
    const r = await consulta.consultar({
      shopIds: [A, A.toUpperCase(), A],
      servico: "corte",
      dia: HOJE,
    });
    expect(r).toHaveLength(1);
    expect(deps.lerLojas).toHaveBeenCalledWith([A]);
  });

  it("cache de 60 s por loja, serviço e dia: dentro dele o motor não roda de novo", async () => {
    const { consulta, deps, avancar } = montar();
    await consulta.consultar({ shopIds: [A], servico: "Corte", dia: HOJE });
    await consulta.consultar({ shopIds: [A], servico: " corte ", dia: HOJE }); // mesmo serviço
    expect(deps.primeiroHorario).toHaveBeenCalledTimes(1);
    await consulta.consultar({ shopIds: [A], servico: "corte", dia: "2026-12-24" }); // outro dia
    await consulta.consultar({ shopIds: [A], servico: "barba", dia: HOJE }); // outro serviço
    expect(deps.lerServicos).toHaveBeenCalledTimes(3);
    avancar(61_000);
    await consulta.consultar({ shopIds: [A], servico: "corte", dia: HOJE });
    expect(deps.lerServicos).toHaveBeenCalledTimes(4);
  });

  it("motor com defeito numa loja: ela fica incerta, a outra responde e o defeito não entra no cache", async () => {
    let quebrar = true;
    const { consulta, deps } = montar({
      primeiroHorario: vi.fn(async ({ serviceId }) => {
        if (serviceId === "s-a" && quebrar) throw new Error("motor");
        return serviceId === "s-a" ? "15:30" : "09:00";
      }),
    });
    const r = await consulta.consultar({ shopIds: [A, B], servico: "corte", dia: HOJE });
    expect(r).toEqual([
      { shopId: A, tem: false, primeiro: null, incerto: true },
      { shopId: B, tem: true, primeiro: "09:00" },
    ]);
    quebrar = false;
    const r2 = await consulta.consultar({ shopIds: [A], servico: "corte", dia: HOJE });
    expect(r2[0]).toEqual({ shopId: A, tem: true, primeiro: "15:30" });
    expect(deps.primeiroHorario).toHaveBeenCalledTimes(3);
  });

  it("o cache tem teto: cheio, sai o mais antigo", async () => {
    const ids = Array.from(
      { length: MAXIMO_NO_CACHE + 3 },
      (_, i) => `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`,
    );
    const { consulta, avancar } = montar({
      lerLojas: vi.fn(async (pedidos: string[]) => pedidos.map((id) => loja(id))),
      lerServicos: vi.fn(async (id: string) => [servico(`s-${id}`, id, 30)]),
      primeiroHorario: vi.fn(async () => "10:00"),
    });
    for (let i = 0; i < ids.length; i += 24) {
      avancar(2_000); // o orçamento de trabalho enche no tempo
      await consulta.consultar({ shopIds: ids.slice(i, i + 24), servico: "corte", dia: HOJE });
    }
    expect(consulta.tamanhoDoCache()).toBe(MAXIMO_NO_CACHE);
  });
});

describe("tem horário: limite de pedidos", () => {
  const liberado = { allowed: true, count: 1, retryAfter: 0 };
  const negado = { allowed: false, count: 121, retryAfter: 60 };

  it("balde por rede e global; nenhum balde leva o id de uma loja", async () => {
    const contar = vi.fn(async () => liberado);
    expect(await recusadoPeloLimiteDaVitrine("200.1.2.3", "200.1.2.3", contar)).toBeNull();
    expect(contar.mock.calls).toEqual([
      ["tem-horario:200.1.2.3", TETO_POR_REDE, 300],
      ["tem-horario:global", TETO_GLOBAL, 300],
    ]);
  });

  it("quem estourou o próprio balde não gasta o global", async () => {
    const contar = vi.fn(async (chave: string) =>
      chave === "tem-horario:global" ? liberado : negado,
    );
    expect(await recusadoPeloLimiteDaVitrine("200.1.2.3", "200.1.2.3", contar)).toBe(60);
    expect(contar).toHaveBeenCalledTimes(1);
  });

  it("sem IP, todos dividem um balde largo; global cheio recusa", async () => {
    const contar = vi.fn(async (chave: string) =>
      chave === "tem-horario:global" ? negado : liberado,
    );
    expect(await recusadoPeloLimiteDaVitrine("unknown", "unknown", contar)).toBe(60);
    expect(contar.mock.calls[0]).toEqual(["tem-horario:ip-desconhecido", TETO_SEM_IP, 300]);
  });

  it("contador fora do ar (o checkRateLimit devolve negado): recusa", async () => {
    const contar = vi.fn(async () => ({ allowed: false, count: 0, retryAfter: 60 }));
    expect(await recusadoPeloLimiteDaVitrine("200.1.2.3", "200.1.2.3", contar)).toBe(60);
  });
});

describe("tem horário: loja fora da vitrine e id inventado são indistinguíveis", () => {
  it("mesma resposta, as mesmas idas ao banco (só a leitura das lojas) e nenhum dos dois no cache", async () => {
    const chamadas = (deps: Dependencias) =>
      (["lerLojas", "lojaPronta", "lerServicos", "primeiroHorario"] as const).map(
        (nome) => (deps[nome] as ReturnType<typeof vi.fn>).mock.calls.length,
      );
    const oculta = montar({
      lerLojas: vi.fn(async () => [loja(A, { marketplace_visible: false })]),
    });
    const inventada = montar({ lerLojas: vi.fn(async () => []) });
    const rOculta = await oculta.consulta.consultar({ shopIds: [A], servico: "corte", dia: HOJE });
    const rInventada = await inventada.consulta.consultar({
      shopIds: [A],
      servico: "corte",
      dia: HOJE,
    });
    expect(rOculta).toEqual(rInventada);
    expect(chamadas(oculta.deps)).toEqual([1, 0, 0, 0]);
    expect(chamadas(inventada.deps)).toEqual([1, 0, 0, 0]);
    expect(oculta.consulta.tamanhoDoCache()).toBe(0);
    expect(inventada.consulta.tamanhoDoCache()).toBe(0);
  });
});

describe("tem horário: o pedido inteiro (status)", () => {
  const liberado = async () => ({ allowed: true, count: 1, retryAfter: 0 });
  function contexto(over: Partial<Parameters<typeof atenderPedido>[1]> = {}) {
    const status = vi.fn();
    const cabecalho = vi.fn();
    const contar = vi.fn(liberado);
    const { consulta } = montar();
    const obterConsulta = vi.fn(async () => consulta);
    return {
      status,
      contar,
      obterConsulta,
      cabecalho,
      ctx: {
        ip: "200.1.2.3",
        rede: "200.1.2.3",
        contar,
        status,
        cabecalho,
        agora: () => AGORA,
        consulta: obterConsulta,
        ...over,
      },
    };
  }

  it("mais de 24 lojas recusa o pedido INTEIRO com 400, sem gastar o limite nem consultar", async () => {
    const { ctx, status, contar, obterConsulta } = contexto();
    const ids = Array.from(
      { length: 25 },
      (_, i) => `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`,
    );
    await expect(atenderPedido({ shopIds: ids, servico: "corte", dia: HOJE }, ctx)).rejects.toThrow(
      "pedido_invalido",
    );
    expect(status).toHaveBeenCalledWith(400);
    expect(contar).not.toHaveBeenCalled();
    expect(obterConsulta).not.toHaveBeenCalled();
  });

  it("dia fora da janela ou que não existe também é 400, sem gastar o limite", async () => {
    const { ctx, status, contar } = contexto();
    await expect(
      atenderPedido({ shopIds: [A], servico: "corte", dia: "2026-02-31" }, ctx),
    ).rejects.toThrow("pedido_invalido");
    await expect(
      atenderPedido({ shopIds: [A], servico: "corte", dia: "2027-03-01" }, ctx),
    ).rejects.toThrow("pedido_invalido");
    expect(status).toHaveBeenCalledWith(400);
    expect(contar).not.toHaveBeenCalled();
  });

  it("limite estourado: 429 com Retry-After e a consulta não roda", async () => {
    const { ctx, status, cabecalho, obterConsulta } = contexto({
      contar: vi.fn(async () => ({ allowed: false, count: 121, retryAfter: 60 })),
    });
    await expect(atenderPedido({ shopIds: [A], servico: "corte", dia: HOJE }, ctx)).rejects.toThrow(
      "rate_limit_exceeded",
    );
    expect(status).toHaveBeenCalledWith(429);
    expect(cabecalho).toHaveBeenCalledWith("Retry-After", "60");
    expect(obterConsulta).not.toHaveBeenCalled();
  });

  it("pedido certo: devolve o dia e as lojas, sem mexer no status", async () => {
    const { ctx, status } = contexto();
    const r = await atenderPedido({ shopIds: [A, A], servico: "corte", dia: HOJE }, ctx);
    expect(r).toEqual({ dia: HOJE, lojas: [{ shopId: A, tem: true, primeiro: "15:30" }] });
    expect(status).not.toHaveBeenCalled();
  });
});

describe("tem horário: o texto do serviço é literal", () => {
  it("curingas do LIKE e do PostgREST saem; menos de 2 letras não é serviço", () => {
    expect(normalizarServico("  Corte_%*  \\ Barba ")).toBe("corte barba");
    expect(normalizarServico("%")).toBe("");
    expect(normalizarServico("a")).toBe("");
    expect(() => entradaTemHorario.parse({ shopIds: [A], servico: "%%", dia: HOJE })).toThrow();
    expect(() => entradaTemHorario.parse({ shopIds: [A], servico: "*", dia: HOJE })).toThrow();
  });

  it("a leitura de serviços recebe o nome já limpo", async () => {
    const { consulta, deps } = montar();
    await consulta.consultar({ shopIds: [A], servico: "Cor%te", dia: HOJE });
    expect(deps.lerServicos).toHaveBeenCalledWith(A, "cor te");
  });
});

describe("tem horário: o cache não segura loja que saiu da vitrine", () => {
  it("loja guardada no cache e ocultada em seguida responde sem horário na hora", async () => {
    let visivel = true;
    const { consulta } = montar({
      lerLojas: vi.fn(async () => [loja(A, { marketplace_visible: visivel })]),
    });
    expect((await consulta.consultar({ shopIds: [A], servico: "corte", dia: HOJE }))[0]!.tem).toBe(
      true,
    );
    visivel = false;
    expect(await consulta.consultar({ shopIds: [A], servico: "corte", dia: HOJE })).toEqual([
      { shopId: A, tem: false, primeiro: null },
    ]);
  });
});

describe("tem horário: os serviços são lidos por loja", () => {
  it("uma loja com muitos serviços com o nome não tira a outra da resposta", async () => {
    const muitos = Array.from({ length: 700 }, (_, i) => servico(`a-${i}`, A, 10 + i));
    const { consulta, deps } = montar({
      lerServicos: vi.fn(async (id: string) => (id === A ? muitos : [servico("s-b", B, 30)])),
      primeiroHorario: vi.fn(async ({ serviceId }) => (serviceId === "s-b" ? "09:00" : "10:00")),
    });
    const r = await consulta.consultar({ shopIds: [A, B], servico: "corte", dia: HOJE });
    expect(r).toEqual([
      { shopId: A, tem: true, primeiro: "10:00" },
      { shopId: B, tem: true, primeiro: "09:00" },
    ]);
    expect(deps.lerServicos).toHaveBeenCalledWith(A, "corte");
    expect(deps.lerServicos).toHaveBeenCalledWith(B, "corte");
    // mesmo que a leitura devolvesse mais, o motor roda no máximo 3 vezes por loja
    expect(deps.primeiroHorario).toHaveBeenCalledTimes(4);
  });

  it("serviço de outra loja que a leitura devolvesse por engano não conta", async () => {
    const { consulta } = montar({ lerServicos: vi.fn(async () => [servico("s-b", B, 30)]) });
    expect((await consulta.consultar({ shopIds: [A], servico: "corte", dia: HOJE }))[0]!.tem).toBe(
      false,
    );
  });
});

describe("tem horário: orçamento de trabalho do processo (muitos IPs não somam carga)", () => {
  it("acabadas as fichas, a loja responde sem horário, sem leitura a mais e sem cache; o tempo devolve", async () => {
    const ids = Array.from(
      { length: FOLGA_DE_FICHAS + 24 },
      (_, i) => `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`,
    );
    const { consulta, deps, avancar } = montar({
      lerLojas: vi.fn(async (pedidos: string[]) => pedidos.map((id) => loja(id))),
      lerServicos: vi.fn(async (id: string) => [servico(`s-${id}`, id, 30)]),
      primeiroHorario: vi.fn(async () => "10:00"),
    });
    for (let i = 0; i < FOLGA_DE_FICHAS; i += 24) {
      await consulta.consultar({ shopIds: ids.slice(i, i + 24), servico: "corte", dia: HOJE });
    }
    expect(deps.lojaPronta).toHaveBeenCalledTimes(FOLGA_DE_FICHAS);
    const sem = await consulta.consultar({
      shopIds: ids.slice(FOLGA_DE_FICHAS),
      servico: "corte",
      dia: HOJE,
    });
    expect(sem.every((x) => !x.tem && x.primeiro === null)).toBe(true);
    expect(deps.lojaPronta).toHaveBeenCalledTimes(FOLGA_DE_FICHAS);
    expect(consulta.tamanhoDoCache()).toBe(FOLGA_DE_FICHAS);
    // 1 s depois, FICHAS_POR_SEGUNDO lojas voltam a ser calculadas
    avancar(1_000);
    const volta = await consulta.consultar({
      shopIds: ids.slice(FOLGA_DE_FICHAS),
      servico: "corte",
      dia: HOJE,
    });
    expect(volta.filter((x) => x.tem)).toHaveLength(FICHAS_POR_SEGUNDO);
  });

  it("o que está no cache não gasta ficha", async () => {
    const { consulta, deps } = montar();
    await consulta.consultar({ shopIds: [A], servico: "corte", dia: HOJE });
    for (let i = 0; i < FOLGA_DE_FICHAS + 10; i++) {
      await consulta.consultar({ shopIds: [A], servico: "corte", dia: HOJE });
    }
    expect(deps.lojaPronta).toHaveBeenCalledTimes(1);
    expect((await consulta.consultar({ shopIds: [B], servico: "corte", dia: HOJE }))[0]!.tem).toBe(
      true,
    );
  });
});

describe("tem horário: vez no processo inteiro", () => {
  it("muitos pedidos juntos não passam de TRABALHOS_AO_MESMO_TEMPO lojas calculando ao mesmo tempo", async () => {
    let agora = 0;
    let maximo = 0;
    const ids = Array.from(
      { length: TETO_EM_ANDAMENTO },
      (_, i) => `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`,
    );
    const { consulta } = montar({
      lerLojas: vi.fn(async (pedidos: string[]) => pedidos.map((id) => loja(id))),
      lerServicos: vi.fn(async (id: string) => [servico(`s-${id}`, id, 30)]),
      primeiroHorario: vi.fn(async () => {
        agora++;
        maximo = Math.max(maximo, agora);
        await new Promise((ok) => setTimeout(ok, 5));
        agora--;
        return "10:00";
      }),
    });
    const r = await Promise.all(
      [0, 20, 40].map((i) =>
        consulta.consultar({ shopIds: ids.slice(i, i + 20), servico: "corte", dia: HOJE }),
      ),
    );
    expect(r.flat().every((x) => x.tem)).toBe(true);
    expect(maximo).toBeLessThanOrEqual(TRABALHOS_AO_MESMO_TEMPO);
    expect(maximo).toBeGreaterThan(6); // e mais de um pedido anda junto
  });

  it("prontidão que lança deixa a loja incerta e não derruba o pedido", async () => {
    const { consulta } = montar({
      lojaPronta: vi.fn(async (id: string) => {
        if (id === A) throw new Error("rede");
        return true;
      }),
    });
    expect(await consulta.consultar({ shopIds: [A, B], servico: "corte", dia: HOJE })).toEqual([
      { shopId: A, tem: false, primeiro: null, incerto: true },
      { shopId: B, tem: true, primeiro: "09:00" },
    ]);
  });
});

describe("tem horário: a espera tem teto", () => {
  it("com TETO_EM_ANDAMENTO lojas pendentes, a próxima responde sem horário na hora", async () => {
    let soltar: () => void = () => {};
    const preso = new Promise<void>((ok) => (soltar = ok));
    const ids = Array.from(
      { length: TETO_EM_ANDAMENTO + 24 },
      (_, i) => `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`,
    );
    const { consulta, deps } = montar({
      lerLojas: vi.fn(async (pedidos: string[]) => pedidos.map((id) => loja(id))),
      lojaPronta: vi.fn(async () => {
        await preso;
        return true;
      }),
      lerServicos: vi.fn(async (id: string) => [servico(`s-${id}`, id, 30)]),
      primeiroHorario: vi.fn(async () => "10:00"),
    });
    const presos: Promise<unknown>[] = [];
    for (let i = 0; i < TETO_EM_ANDAMENTO; i += 20) {
      presos.push(
        consulta.consultar({ shopIds: ids.slice(i, i + 20), servico: "corte", dia: HOJE }),
      );
    }
    await new Promise((ok) => setTimeout(ok, 0));
    const recusado = await consulta.consultar({
      shopIds: ids.slice(TETO_EM_ANDAMENTO),
      servico: "corte",
      dia: HOJE,
    });
    expect(recusado.every((x) => !x.tem)).toBe(true);
    soltar();
    const r = await Promise.all(presos);
    expect((r.flat() as { tem: boolean }[]).every((x) => x.tem)).toBe(true);
    expect(deps.lojaPronta).toHaveBeenCalledTimes(TETO_EM_ANDAMENTO);
    // terminado o trabalho, a espera esvazia e a loja volta a ser calculada
    const depois = await consulta.consultar({
      shopIds: ids.slice(TETO_EM_ANDAMENTO, TETO_EM_ANDAMENTO + 1),
      servico: "corte",
      dia: HOJE,
    });
    expect(depois[0]!.tem).toBe(true);
  });
});

describe("tem horário: falhas e capacidade", () => {
  it("motor que avisa falha por nota não vira 'sem horário' no cache", async () => {
    let falhar = true;
    const { consulta, deps } = montar({
      primeiroHorario: vi.fn(async () => {
        if (falhar) throw new Error("tem_horario_motor_falhou");
        return "09:00";
      }),
    });
    expect((await consulta.consultar({ shopIds: [A], servico: "corte", dia: HOJE }))[0]!.tem).toBe(
      false,
    );
    expect(consulta.tamanhoDoCache()).toBe(0);
    falhar = false;
    expect((await consulta.consultar({ shopIds: [A], servico: "corte", dia: HOJE }))[0]!.tem).toBe(
      true,
    );
    expect(deps.primeiroHorario).toHaveBeenCalledTimes(2);
  });

  it("sem fichas e nada no cache: nem a leitura das lojas é feita", async () => {
    const ids = Array.from(
      { length: FOLGA_DE_FICHAS + 24 },
      (_, i) => `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`,
    );
    const { consulta, deps } = montar({
      lerLojas: vi.fn(async (pedidos: string[]) => pedidos.map((id) => loja(id))),
      lerServicos: vi.fn(async (id: string) => [servico(`s-${id}`, id, 30)]),
      primeiroHorario: vi.fn(async () => "10:00"),
    });
    for (let i = 0; i < FOLGA_DE_FICHAS; i += 24) {
      await consulta.consultar({ shopIds: ids.slice(i, i + 24), servico: "corte", dia: HOJE });
    }
    const leiturasAntes = vi.mocked(deps.lerLojas).mock.calls.length;
    const sem = await consulta.consultar({
      shopIds: ids.slice(FOLGA_DE_FICHAS),
      servico: "corte",
      dia: HOJE,
    });
    expect(sem.every((x) => !x.tem)).toBe(true);
    expect(vi.mocked(deps.lerLojas).mock.calls.length).toBe(leiturasAntes);
    // a que está no cache ainda é servida (e relida, para sair da vitrine na hora)
    const doCache = await consulta.consultar({ shopIds: [ids[0]!], servico: "corte", dia: HOJE });
    expect(doCache[0]!.tem).toBe(true);
    expect(vi.mocked(deps.lerLojas).mock.calls.length).toBe(leiturasAntes + 1);
  });
});

describe("tem horário: negativo incompleto e capacidade", () => {
  it("com mais de 3 serviços com o nome e nenhum horário nos 3: incerto, fora do cache", async () => {
    const quatro = [10, 20, 30, 40].map((d, i) => servico(`a-${i}`, A, d));
    const { consulta } = montar({
      lerServicos: vi.fn(async () => quatro),
      primeiroHorario: vi.fn(async () => null),
    });
    expect((await consulta.consultar({ shopIds: [A], servico: "corte", dia: HOJE }))[0]).toEqual({
      shopId: A,
      tem: false,
      primeiro: null,
      incerto: true,
    });
    expect(consulta.tamanhoDoCache()).toBe(0);
  });

  it("com até 3 serviços e nenhum horário, o 'sem horário' entra no cache", async () => {
    const { consulta } = montar({ primeiroHorario: vi.fn(async () => null) });
    await consulta.consultar({ shopIds: [A], servico: "corte", dia: HOJE });
    expect(consulta.tamanhoDoCache()).toBe(1);
  });

  it("sem capacidade, só as lojas com cache são lidas", async () => {
    const ids = Array.from(
      { length: FOLGA_DE_FICHAS + 23 },
      (_, i) => `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`,
    );
    const { consulta, deps } = montar({
      lerLojas: vi.fn(async (pedidos: string[]) => pedidos.map((id) => loja(id))),
      lerServicos: vi.fn(async (id: string) => [servico(`s-${id}`, id, 30)]),
      primeiroHorario: vi.fn(async () => "10:00"),
    });
    for (let i = 0; i < FOLGA_DE_FICHAS; i += 24) {
      await consulta.consultar({ shopIds: ids.slice(i, i + 24), servico: "corte", dia: HOJE });
    }
    vi.mocked(deps.lerLojas).mockClear();
    const misto = [ids[0]!, ...ids.slice(FOLGA_DE_FICHAS)];
    const r = await consulta.consultar({ shopIds: misto, servico: "corte", dia: HOJE });
    expect(deps.lerLojas).toHaveBeenCalledWith([ids[0]]);
    expect(r[0]!.tem).toBe(true);
    expect(r.slice(1).every((x) => !x.tem)).toBe(true);
  });
});

describe("tem horário: vaga para a leitura das lojas", () => {
  it("com LEITURAS_AO_MESMO_TEMPO leituras presas, o próximo pedido não lê e responde incerto", async () => {
    let soltar: () => void = () => {};
    const preso = new Promise<void>((ok) => (soltar = ok));
    const { consulta, deps } = montar({
      lerLojas: vi.fn(async (pedidos: string[]) => {
        await preso;
        return pedidos.map((id) => loja(id));
      }),
    });
    const presos = Array.from({ length: LEITURAS_AO_MESMO_TEMPO }, () =>
      consulta.consultar({ shopIds: [A], servico: "corte", dia: HOJE }),
    );
    await new Promise((ok) => setTimeout(ok, 0));
    const recusado = await consulta.consultar({ shopIds: [B], servico: "corte", dia: HOJE });
    expect(recusado).toEqual([{ shopId: B, tem: false, primeiro: null, incerto: true }]);
    expect(deps.lerLojas).toHaveBeenCalledTimes(LEITURAS_AO_MESMO_TEMPO);
    soltar();
    await Promise.all(presos);
    // as vagas voltam
    expect((await consulta.consultar({ shopIds: [B], servico: "corte", dia: HOJE }))[0]!.tem).toBe(
      true,
    );
  });

  it("leitura das lojas que lança libera a vaga", async () => {
    let falhar = true;
    const { consulta } = montar({
      lerLojas: vi.fn(async (pedidos: string[]) => {
        if (falhar) throw new Error("banco");
        return pedidos.map((id) => loja(id));
      }),
    });
    for (let i = 0; i < LEITURAS_AO_MESMO_TEMPO + 2; i++) {
      await expect(
        consulta.consultar({ shopIds: [A], servico: "corte", dia: HOJE }),
      ).rejects.toThrow();
    }
    falhar = false;
    expect((await consulta.consultar({ shopIds: [A], servico: "corte", dia: HOJE }))[0]!.tem).toBe(
      true,
    );
  });
});

describe("tem horário: loja não conferida responde incerto, nunca 'sem horário'", () => {
  const OCULTA = "55555555-5555-4555-8555-555555555555";
  const INCERTO = { tem: false, primeiro: null, incerto: true };

  it("sem ficha nem vaga: incerto para qualquer id (real, oculta ou inventada), sem ler nada", async () => {
    const ids = Array.from(
      { length: FOLGA_DE_FICHAS },
      (_, i) => `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`,
    );
    const { consulta, deps } = montar({
      lerLojas: vi.fn(async (pedidos: string[]) =>
        [...ids, A].filter((id) => pedidos.includes(id)).map((id) => loja(id)),
      ),
      lerServicos: vi.fn(async (id: string) => [servico(`s-${id}`, id, 30)]),
      primeiroHorario: vi.fn(async () => "10:00"),
    });
    for (let i = 0; i < FOLGA_DE_FICHAS; i += 24) {
      await consulta.consultar({ shopIds: ids.slice(i, i + 24), servico: "corte", dia: HOJE });
    }
    vi.mocked(deps.lerLojas).mockClear();
    const r = await consulta.consultar({
      shopIds: [A, OCULTA, INVENTADA],
      servico: "corte",
      dia: HOJE,
    });
    expect(r).toEqual([A, OCULTA, INVENTADA].map((shopId) => ({ shopId, ...INCERTO })));
    expect(deps.lerLojas).not.toHaveBeenCalled();
    expect(consulta.tamanhoDoCache()).toBe(FOLGA_DE_FICHAS);
    // e a que está no cache continua servida (lida para conferir a vitrine), não incerta
    const misto = await consulta.consultar({
      shopIds: [ids[0]!, INVENTADA],
      servico: "corte",
      dia: HOJE,
    });
    expect(misto).toEqual([
      { shopId: ids[0], tem: true, primeiro: "10:00" },
      { shopId: INVENTADA, ...INCERTO },
    ]);
  });

  it("leituras cheias: incerto para todos os ids do pedido, sem ler", async () => {
    let soltar: () => void = () => {};
    const preso = new Promise<void>((ok) => (soltar = ok));
    const { consulta } = montar({
      lerLojas: vi.fn(async (pedidos: string[]) => {
        await preso;
        return [loja(A), loja(B)].filter((l) => pedidos.includes(l.id));
      }),
    });
    const presos = Array.from({ length: LEITURAS_AO_MESMO_TEMPO }, () =>
      consulta.consultar({ shopIds: [A], servico: "corte", dia: HOJE }),
    );
    await new Promise((ok) => setTimeout(ok, 0));
    const r = await consulta.consultar({
      shopIds: [B, OCULTA, INVENTADA],
      servico: "corte",
      dia: HOJE,
    });
    expect(r).toEqual([B, OCULTA, INVENTADA].map((shopId) => ({ shopId, ...INCERTO })));
    soltar();
    await Promise.all(presos);
  });

  it("motor que falha (exceção ou nota) e prontidão que falha: incerto naquela loja, sem cache", async () => {
    const { consulta } = montar({
      lojaPronta: vi.fn(async (id: string) => {
        if (id === B) throw new Error("rede");
        return true;
      }),
      primeiroHorario: vi.fn(async () => {
        throw new Error("tem_horario_motor_falhou");
      }),
    });
    const r = await consulta.consultar({ shopIds: [A, B], servico: "corte", dia: HOJE });
    expect(r).toEqual([
      { shopId: A, ...INCERTO },
      { shopId: B, ...INCERTO },
    ]);
    expect(consulta.tamanhoDoCache()).toBe(0);
  });

  it("sem vazamento: com o motor e a prontidão falhando, oculta e inventada seguem iguais, sem incerto", async () => {
    const { consulta, deps } = montar({
      lerLojas: vi.fn(async (ids: string[]) =>
        [loja(A), loja(OCULTA, { marketplace_visible: false })].filter((l) => ids.includes(l.id)),
      ),
      lojaPronta: vi.fn(async () => {
        throw new Error("rede");
      }),
      primeiroHorario: vi.fn(async () => {
        throw new Error("tem_horario_motor_falhou");
      }),
    });
    const r = await consulta.consultar({
      shopIds: [OCULTA, INVENTADA, A],
      servico: "corte",
      dia: HOJE,
    });
    expect(r[0]).toEqual({ shopId: OCULTA, tem: false, primeiro: null });
    expect(r[1]).toEqual({ shopId: INVENTADA, tem: false, primeiro: null });
    expect(r[2]).toEqual({ shopId: A, ...INCERTO });
    // a oculta nunca chega à prontidão nem ao motor
    expect(vi.mocked(deps.lojaPronta).mock.calls.map((c) => c[0])).toEqual([A]);
    expect(deps.primeiroHorario).not.toHaveBeenCalled();
  });
});

describe("tem horário: incerto sem capacidade não separa oculta de inventada", () => {
  it("loja do cache que saiu da vitrine e id inventado respondem os dois incerto", async () => {
    const ids = Array.from(
      { length: FOLGA_DE_FICHAS },
      (_, i) => `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`,
    );
    const ocultas = new Set<string>();
    const { consulta } = montar({
      lerLojas: vi.fn(async (pedidos: string[]) =>
        ids
          .filter((id) => pedidos.includes(id))
          .map((id) => loja(id, { marketplace_visible: !ocultas.has(id) })),
      ),
      lerServicos: vi.fn(async (id: string) => [servico(`s-${id}`, id, 30)]),
      primeiroHorario: vi.fn(async () => "10:00"),
    });
    for (let i = 0; i < FOLGA_DE_FICHAS; i += 24) {
      await consulta.consultar({ shopIds: ids.slice(i, i + 24), servico: "corte", dia: HOJE });
    }
    ocultas.add(ids[0]!);
    const r = await consulta.consultar({
      shopIds: [ids[0]!, INVENTADA],
      servico: "corte",
      dia: HOJE,
    });
    expect(r).toEqual([
      { shopId: ids[0], tem: false, primeiro: null, incerto: true },
      { shopId: INVENTADA, tem: false, primeiro: null, incerto: true },
    ]);
  });
});
