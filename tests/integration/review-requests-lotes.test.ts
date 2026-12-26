import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { makeSupabaseMock } from "../setup/supabase-mock";

/*
 * Rotina do pedido de avaliação em lotes (R63 lote 2, item D), rodando de verdade com o mock único
 * do Supabase e a entrega da Evolution simulada:
 * - cada execução tem teto POR LOJA e uma loja com fila grande não segura as outras;
 * - pausa entre dois envios da MESMA loja; lojas diferentes não esperam;
 * - a linha é reservada (survey_sent_at) ANTES de enviar: duas execuções ao mesmo tempo não
 *   mandam o mesmo pedido, e a reserva volta quando se sabe que nada saiu;
 * - só envia das 9h às 20h no fuso da loja, sem marcar nem descartar o que ficou para depois;
 * - passou de 14 dias: descartado COM registro.
 */
type Row = Record<string, unknown>;
const state = vi.hoisted(() => ({
  sb: null as null | ReturnType<typeof import("../setup/supabase-mock").makeSupabaseMock>,
  send: vi.fn(),
  rate: vi.fn(),
  info: vi.fn(),
  error: vi.fn(),
  warn: vi.fn(),
  portao: vi.fn(),
  pausa: 0,
  linhasPorLeitura: 200,
  leituras: 10,
}));
vi.mock("@/integrations/supabase/client.server", () => ({
  get supabaseAdmin() {
    return state.sb;
  },
}));
vi.mock("@/lib/atendimento/evolution.server", () => ({ sendTextForShop: state.send }));
vi.mock("@/lib/atendimento/portao-do-envio.server", () => ({ consultarPortao: state.portao }));
vi.mock("@/lib/infra/rate-limit.server", () => ({
  checkRateLimit: state.rate,
  getClientIp: () => "synthetic-loopback",
  tooManyRequests: () => new Response(null, { status: 429 }),
}));
vi.mock("@/lib/infra/logger", () => ({
  logger: { error: state.error, info: state.info, warn: state.warn },
}));
// a pausa é zero, menos no caso que mede o tempo real entre os envios da mesma loja
vi.mock("@/lib/atendimento/pedidos-de-avaliacao", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/atendimento/pedidos-de-avaliacao")>()),
  get PAUSA_ENTRE_ENVIOS_DA_LOJA_MS() {
    return state.pausa;
  },
  get LINHAS_POR_LEITURA() {
    return state.linhasPorLeitura;
  },
  get LEITURAS_POR_EXECUCAO() {
    return state.leituras;
  },
}));
import { Route as Reviews } from "@/routes/api/public/hooks/review-requests";

type Post = (context: { request: Request }) => Promise<Response>;
const review = (Reviews.options.server as { handlers: { POST: Post } }).handlers.POST;
const request = () => ({
  request: new Request("https://qa.example.invalid/job", {
    method: "POST",
    headers: { "x-cron-secret": "qa-synthetic-cron" },
  }),
});

const MEIO_DIA_EM_SP = "2026-12-24T15:00:00Z";
const horas = (n: number) => new Date(Date.now() - n * 3600000).toISOString();

function atendimento(id: string, loja: string, antesHoras = 3, extra: Row = {}): Row {
  return {
    id,
    shop_id: loja,
    client_id: `client-${id}`,
    status: "completed",
    starts_at: horas(antesHoras),
    review_request_sent_at: null,
    survey_sent_at: null,
    confirmation_sent_at: null,
    reminder_24h_sent_at: null,
    reminder_2h_sent_at: null,
    shops: { name: `Loja ${loja}`, slug: loja, timezone: "America/Sao_Paulo" },
    clients: { name: "Sintético Teste", phone: "11987654321" },
    ...extra,
  };
}

function montar(linhas: Row[]) {
  state.sb = makeSupabaseMock(
    { appointments: linhas, idempotency_keys: [] },
    { gravar: true, unicas: { idempotency_keys: ["key"] } },
  );
}
const linha = (id: string) => state.sb!.tabelas.appointments!.find((r) => r.id === id)!;
const enviadosDaLoja = (loja: string) => state.send.mock.calls.filter((c) => c[0] === loja).length;

async function rodarUma() {
  const resposta = await review(request());
  return { status: resposta.status, corpo: (await resposta.json()) as Record<string, number> };
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(MEIO_DIA_EM_SP));
  vi.stubEnv("CRON_SECRET", "qa-synthetic-cron");
  state.send.mockReset().mockResolvedValue({ sent: true });
  state.rate.mockReset().mockResolvedValue({ allowed: true });
  state.portao.mockReset().mockResolvedValue("liberado");
  state.info.mockReset();
  state.error.mockReset();
  state.warn.mockReset();
  state.pausa = 0;
  state.linhasPorLeitura = 200;
  state.leituras = 10;
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

describe("teto por loja: uma loja com fila grande não segura as outras", () => {
  it("A com 30 na fila e B com 3: A envia 20 (os mais antigos), B envia os 3", async () => {
    const a = Array.from({ length: 30 }, (_, i) => atendimento(`a-${i}`, "loja-a", 100 + i));
    const b = Array.from({ length: 3 }, (_, i) => atendimento(`b-${i}`, "loja-b", 5 + i));
    montar([...a, ...b]);
    const { status, corpo } = await rodarUma();
    expect(status).toBe(200);
    expect(corpo.sent).toBe(23);
    expect(enviadosDaLoja("loja-a")).toBe(20);
    expect(enviadosDaLoja("loja-b")).toBe(3);
    // os 20 mais antigos de A saíram; os 10 mais novos seguem na fila
    const maisNovos = a.slice(0, 10).map((x) => x.id as string); // a-0..a-9 são os MAIS NOVOS (100 h)
    expect(maisNovos.every((id) => linha(id).review_request_sent_at === null)).toBe(true);
    expect(linha("a-29").review_request_sent_at).not.toBeNull();
    // a próxima execução (15 minutos depois) pega o resto de A
    const segunda = await rodarUma();
    expect(segunda.corpo.sent).toBe(10);
    expect(enviadosDaLoja("loja-a")).toBe(30);
  });

  it("muitas lojas: cada uma recebe o seu teto, nenhuma fica sem vez", async () => {
    const linhas: Row[] = [];
    for (let loja = 0; loja < 5; loja++) {
      for (let i = 0; i < 25; i++) {
        linhas.push(atendimento(`l${loja}-${i}`, `loja-${loja}`, 10 + loja * 30 + i));
      }
    }
    montar(linhas);
    const { corpo } = await rodarUma();
    expect(corpo.sent).toBe(100);
    for (let loja = 0; loja < 5; loja++) expect(enviadosDaLoja(`loja-${loja}`)).toBe(20);
  });
});

describe("pausa entre dois envios da mesma loja; lojas diferentes não esperam", () => {
  it("A faz 3 envios com pausa entre eles; B envia o seu logo no começo", async () => {
    state.pausa = 200;
    const tempos: Array<{ loja: string; em: number }> = [];
    state.send.mockImplementation(async (loja: string) => {
      tempos.push({ loja, em: performance.now() });
      return { sent: true };
    });
    montar([
      atendimento("a-1", "loja-a", 10),
      atendimento("a-2", "loja-a", 9),
      atendimento("a-3", "loja-a", 8),
      atendimento("b-1", "loja-b", 7),
    ]);
    const { corpo } = await rodarUma();
    expect(corpo.sent).toBe(4);
    const deA = tempos.filter((t) => t.loja === "loja-a").map((t) => t.em);
    const deB = tempos.filter((t) => t.loja === "loja-b").map((t) => t.em);
    expect(deA[1] - deA[0]).toBeGreaterThanOrEqual(180);
    expect(deA[2] - deA[1]).toBeGreaterThanOrEqual(180);
    // B não esperou nenhuma pausa de A: saiu junto do primeiro envio de A
    expect(Math.abs(deB[0] - deA[0])).toBeLessThan(150);
  });
});

describe("reserva da linha antes de enviar", () => {
  it("no momento do envio a linha já está reservada (survey_sent_at)", async () => {
    montar([atendimento("a-1", "loja-a")]);
    let reservadaNoEnvio: unknown = "nao-chamou";
    state.send.mockImplementation(async () => {
      reservadaNoEnvio = linha("a-1").survey_sent_at;
      return { sent: true };
    });
    await rodarUma();
    expect(reservadaNoEnvio).not.toBeNull();
    expect(linha("a-1").review_request_sent_at).not.toBeNull();
  });

  it("duas execuções ao mesmo tempo mandam cada pedido UMA vez", async () => {
    montar(Array.from({ length: 6 }, (_, i) => atendimento(`a-${i}`, "loja-a", 10 + i)));
    const [um, dois] = await Promise.all([rodarUma(), rodarUma()]);
    expect(state.send).toHaveBeenCalledTimes(6);
    expect(um.corpo.sent + dois.corpo.sent).toBe(6);
    // cada pedido saiu para um cliente diferente, uma única vez (o cliente é o do atendimento)
    const clientes = state.send.mock.calls.map((c) => c[3].finalidade.clienteId as string);
    expect(new Set(clientes).size).toBe(6);
    // cada atendimento tem uma única reserva de envio
    const chaves = state.sb!.tabelas.idempotency_keys!.map((k) => k.key);
    expect(new Set(chaves).size).toBe(6);
  });

  it("o pedido que o painel já enviou (survey_sent_at) não entra na rotina", async () => {
    montar([
      atendimento("a-1", "loja-a", 10, { survey_sent_at: horas(1) }),
      atendimento("a-2", "loja-a", 9),
    ]);
    const { corpo } = await rodarUma();
    expect(corpo.considered).toBe(1);
    expect(corpo.sent).toBe(1);
    expect(state.send).toHaveBeenCalledTimes(1);
  });

  it("nada saiu (instância sem conexão): a reserva volta e o pedido segue na fila", async () => {
    montar([atendimento("a-1", "loja-a")]);
    state.send.mockResolvedValue({ sent: false, skipped: "not_connected" });
    const primeira = await rodarUma();
    expect(primeira.status).toBe(200);
    expect(primeira.corpo.skipped).toBe(1);
    expect(linha("a-1").survey_sent_at).toBeNull();
    expect(linha("a-1").review_request_sent_at).toBeNull();
    // conectou: a próxima execução envia
    state.send.mockResolvedValue({ sent: true });
    const segunda = await rodarUma();
    expect(segunda.corpo.sent).toBe(1);
  });

  it("entrega incerta: a reserva FICA (reenviar por cima poderia duplicar) e a rotina avisa", async () => {
    montar([atendimento("a-1", "loja-a")]);
    state.send.mockResolvedValue({ sent: false, skipped: "send_error" });
    const { status, corpo } = await rodarUma();
    expect(status).toBe(503);
    expect(corpo.recoveryRequired).toBe(1);
    expect(linha("a-1").survey_sent_at).not.toBeNull();
    // a próxima execução não tenta de novo
    const segunda = await rodarUma();
    expect(segunda.corpo.considered).toBe(0);
    expect(state.send).toHaveBeenCalledTimes(1);
  });
});

describe("leitura por cursor: nada se repete e todas as lojas têm vez", () => {
  it("250 lojas com 1 pedido cada (mais de uma página de 200): cada uma recebe uma vez", async () => {
    montar(Array.from({ length: 250 }, (_, i) => atendimento(`a-${i}`, `loja-${i}`, 10 + i / 100)));
    const { status, corpo } = await rodarUma();
    expect(status).toBe(200);
    expect(corpo.considered).toBe(250);
    expect(corpo.sent).toBe(250);
    const clientes = state.send.mock.calls.map((c) => c[3].finalidade.clienteId as string);
    expect(new Set(clientes).size).toBe(250);
  });

  it("100 lojas fora do horário com os pedidos mais antigos não seguram a loja que está dentro", async () => {
    const forasDoHorario = Array.from({ length: 100 }, (_, i) =>
      atendimento(`fora-${i}`, `noite-${i}`, 200 + i, {
        shops: { name: "Noite", slug: "noite", timezone: "Pacific/Auckland" },
      }),
    );
    montar([...forasDoHorario, atendimento("dentro", "loja-sp", 3)]);
    const { corpo } = await rodarUma();
    expect(corpo.sent).toBe(1);
    expect(corpo.lojasForaDoHorario).toBe(100);
    expect(enviadosDaLoja("loja-sp")).toBe(1);
  });
});

describe("fuso da loja", () => {
  it("fuso inválido: não envia (fecha em erro) e não marca nada", async () => {
    montar([
      atendimento("a-1", "loja-a", 5, {
        shops: { name: "A", slug: "a", timezone: "Marte/Olimpo" },
      }),
    ]);
    const { corpo } = await rodarUma();
    expect(corpo.sent).toBe(0);
    expect(corpo.lojasForaDoHorario).toBe(1);
    expect(linha("a-1").survey_sent_at).toBeNull();
    // e o aviso aparece no log (não passa por "fora do horário" calado)
    expect(state.warn).toHaveBeenCalledWith(
      expect.stringContaining("fuso da loja inválido"),
      expect.objectContaining({ shopId: "loja-a" }),
    );
  });

  it("fuso com espaço nas pontas vale; ausente não envia nem adivinha Brasília", async () => {
    montar([
      atendimento("a-1", "loja-a", 5, {
        shops: { name: "A", slug: "a", timezone: " America/Sao_Paulo " },
      }),
      atendimento("b-1", "loja-b", 5, { shops: { name: "B", slug: "b", timezone: null } }),
    ]);
    const { corpo } = await rodarUma();
    expect(corpo.sent).toBe(1);
    expect(linha("b-1").survey_sent_at).toBeNull();
    expect(state.warn).toHaveBeenCalledWith(
      expect.stringContaining("fuso da loja"),
      expect.objectContaining({ shopId: "loja-b" }),
    );
  });
});

describe("horário de envio: só das 9h às 20h no fuso da loja", () => {
  it.each([
    ["23h em São Paulo", "2026-12-25T02:00:00Z"],
    ["8h59 em São Paulo", "2026-12-24T11:59:00Z"],
    ["20h em São Paulo", "2026-12-24T23:00:00Z"],
  ])("%s: nada sai e nada é marcado nem descartado", async (_nome, instante) => {
    montar([atendimento("a-1", "loja-a", 4), atendimento("a-2", "loja-a", 5)]);
    // os atendimentos são criados relativos ao relógio já movido
    vi.setSystemTime(new Date(instante));
    for (const l of state.sb!.tabelas.appointments!) {
      l.starts_at = new Date(Date.now() - 4 * 3600000).toISOString();
    }
    const { status, corpo } = await rodarUma();
    expect(status).toBe(200);
    expect(corpo.sent).toBe(0);
    expect(corpo.lojasForaDoHorario).toBe(1);
    expect(state.send).not.toHaveBeenCalled();
    expect(linha("a-1").review_request_sent_at).toBeNull();
    expect(linha("a-1").survey_sent_at).toBeNull();
  });

  it("o pedido da noite sai na manhã seguinte, às 9h", async () => {
    montar([atendimento("a-1", "loja-a", 4)]);
    vi.setSystemTime(new Date("2026-12-25T02:00:00Z")); // 23h
    linha("a-1").starts_at = new Date(Date.now() - 4 * 3600000).toISOString();
    expect((await rodarUma()).corpo.sent).toBe(0);
    vi.setSystemTime(new Date("2026-12-25T12:00:00Z")); // 9h
    const manha = await rodarUma();
    expect(manha.corpo.sent).toBe(1);
  });

  it("uma loja fora do horário não segura a que está dentro", async () => {
    montar([
      atendimento("a-1", "loja-a", 5, {
        shops: { name: "Loja a", slug: "loja-a", timezone: "Pacific/Auckland" },
      }),
      atendimento("b-1", "loja-b", 5),
    ]);
    // 15h em São Paulo = 4h em Auckland (no dia seguinte): só a loja de São Paulo envia
    const { corpo } = await rodarUma();
    expect(corpo.sent).toBe(1);
    expect(corpo.lojasForaDoHorario).toBe(1);
    expect(enviadosDaLoja("loja-b")).toBe(1);
    expect(enviadosDaLoja("loja-a")).toBe(0);
  });
});

describe("passou de 14 dias: descartado com registro, nunca esquecido", () => {
  it("o vencido é marcado como tratado e registrado; o do dia 13 ainda é enviado", async () => {
    montar([
      atendimento("velho", "loja-a", 15 * 24),
      atendimento("limite", "loja-a", 13 * 24),
      atendimento("novo", "loja-b", 3),
    ]);
    const { status, corpo } = await rodarUma();
    expect(status).toBe(200);
    expect(corpo.sent).toBe(2);
    expect(corpo.descartados).toBe(1);
    expect(linha("velho").review_request_sent_at).not.toBeNull();
    expect(linha("velho").survey_sent_at).toBeNull();
    // o descarte não manda mensagem nenhuma
    expect(state.send.mock.calls.some((c) => String(c[2]).length === 0)).toBe(false);
    expect(state.send).toHaveBeenCalledTimes(2);
    const registro = state.info.mock.calls.find((c) => c[0].includes("descartados"));
    expect(registro).toBeTruthy();
    expect(JSON.stringify(registro)).toContain("velho");
    expect(JSON.stringify(registro)).toContain("loja-a"); // as lojas afetadas
    expect(JSON.stringify(registro)).toContain("expired");
    // a próxima execução não volta a ver o descartado
    state.info.mockReset();
    const segunda = await rodarUma();
    expect(segunda.corpo.descartados).toBe(0);
  });

  it("mesmo fora do horário de envio o vencido é descartado (o prazo não espera)", async () => {
    montar([atendimento("velho", "loja-a", 15 * 24)]);
    vi.setSystemTime(new Date("2026-12-25T02:00:00Z")); // 23h em São Paulo
    linha("velho").starts_at = new Date(Date.now() - 15 * 24 * 3600000).toISOString();
    const { corpo } = await rodarUma();
    expect(corpo.sent).toBe(0);
    expect(corpo.descartados).toBe(1);
  });
});

describe("falhas isoladas", () => {
  it("a reserva não voltou (a atualização falhou): a rotina avisa (503), o pedido não some calado", async () => {
    montar([atendimento("a-1", "loja-a")]);
    state.send.mockResolvedValue({ sent: false, skipped: "not_connected" });
    const original = state.sb!.from.bind(state.sb);
    state.sb!.from = ((tabela: string) => {
      const consulta = original(tabela) as Record<string, (...a: unknown[]) => unknown>;
      if (tabela !== "appointments") return consulta;
      const atualizar = consulta.update!;
      consulta.update = (dados: unknown, ...resto: unknown[]) => {
        if ((dados as Row)?.survey_sent_at === null) {
          const falha: Record<string, unknown> = {};
          falha.eq = () => falha;
          falha.then = (ok: (r: unknown) => unknown) =>
            ok({ data: null, error: { code: "XX000", message: "falha sintética" } });
          return falha;
        }
        return atualizar(dados, ...resto);
      };
      return consulta;
    }) as NonNullable<typeof state.sb>["from"];
    const { status, corpo } = await rodarUma();
    expect(status).toBe(503);
    expect(corpo.recoveryRequired).toBe(1);
    expect(state.error.mock.calls.some((c) => String(c[0]).includes("devolveu a reserva"))).toBe(
      true,
    );
  });

  it("falha ao descartar os vencidos: os pedidos do dia saem e a rotina avisa (503)", async () => {
    montar([atendimento("velho", "loja-a", 20 * 24), atendimento("a-1", "loja-b", 3)]);
    const original = state.sb!.from.bind(state.sb);
    state.sb!.from = ((tabela: string) => {
      const consulta = original(tabela) as Record<string, (...a: unknown[]) => unknown>;
      if (tabela !== "appointments") return consulta;
      const atualizar = consulta.update!;
      consulta.update = (dados: unknown, ...resto: unknown[]) => {
        const real = atualizar(dados, ...resto) as Record<string, unknown>;
        // só o descarte usa .in(...): ele falha, o resto (marcador do envio) segue normal
        const falha: Record<string, unknown> = {};
        for (const m of ["eq", "in", "is", "select"]) falha[m] = () => falha;
        falha.then = (ok: (r: unknown) => unknown) =>
          ok({ data: null, error: { code: "XX000", message: "falha sintética" } });
        const proxy: unknown = new Proxy(real, {
          get(alvo, propriedade) {
            if (propriedade === "in") return () => falha;
            const valor = alvo[propriedade as string];
            if (typeof valor !== "function") return valor;
            return (...argumentos: unknown[]) => {
              const retorno = (valor as (...a: unknown[]) => unknown).apply(alvo, argumentos);
              return retorno === alvo ? proxy : retorno;
            };
          },
        });
        return proxy;
      };
      return consulta;
    }) as NonNullable<typeof state.sb>["from"];
    const { status, corpo } = await rodarUma();
    expect(status).toBe(503);
    expect(corpo.ok).toBe(false);
    expect(corpo.sent).toBe(1);
    expect(corpo.descartados).toBe(0);
  });

  it("um erro inesperado numa loja não derruba as outras nem a resposta", async () => {
    montar([atendimento("a-1", "loja-a", 8), atendimento("b-1", "loja-b", 7)]);
    state.portao.mockImplementation(async (loja: string) => {
      if (loja === "loja-a") throw new Error("rede caiu");
      return "liberado";
    });
    const { status, corpo } = await rodarUma();
    expect(status).toBe(503);
    expect(corpo.recoveryRequired).toBe(1);
    expect(corpo.sent).toBe(1);
    expect(enviadosDaLoja("loja-b")).toBe(1);
  });

  it("o descarte dos vencidos roda mesmo com a fila cheia e o orçamento esgotado", async () => {
    montar([
      ...Array.from({ length: 4 }, (_, i) => atendimento(`a-${i}`, "loja-a", 10 + i)),
      atendimento("velho", "loja-a", 20 * 24),
    ]);
    state.send.mockImplementation(async () => {
      vi.setSystemTime(new Date(Date.now() + 50_000));
      return { sent: true };
    });
    const { corpo } = await rodarUma();
    expect(corpo.adiados).toBe(3);
    expect(corpo.descartados).toBe(1);
    expect(linha("velho").review_request_sent_at).not.toBeNull();
  });
});

describe("orçamento: o envio só começa dentro do prazo", () => {
  it("o portão demorou além do prazo: nada é reservado nem enviado, o pedido fica para a próxima", async () => {
    montar([atendimento("a-1", "loja-a", 5), atendimento("a-2", "loja-a", 4)]);
    state.portao.mockImplementation(async () => {
      vi.setSystemTime(new Date(Date.now() + 50_000));
      return "liberado";
    });
    const { status, corpo } = await rodarUma();
    expect(status).toBe(200);
    expect(corpo.sent).toBe(0);
    expect(corpo.adiados).toBe(2);
    expect(state.send).not.toHaveBeenCalled();
    expect(linha("a-1").survey_sent_at).toBeNull();
  });

  it("a leitura que bate no teto avisa (leituraNoTeto) em vez de calar", async () => {
    // teto pequeno só neste caso (3 leituras de 20 linhas): 10 lojas com 7 pedidos entrelaçados
    // no tempo são 70 linhas, mais do que cabe, e nenhuma loja chega a 20 pedidos
    state.linhasPorLeitura = 20;
    state.leituras = 3;
    const muitas: Row[] = [];
    for (let i = 0; i < 7; i++) {
      for (let loja = 0; loja < 10; loja++) {
        muitas.push(atendimento(`l${loja}-${i}`, `loja-${loja}`, 5 + (i * 10 + loja) / 10000));
      }
    }
    montar(muitas);
    const { corpo } = await rodarUma();
    expect(corpo.leituraNoTeto).toBe(true);
    expect(corpo.sent).toBe(60);
    // o que ficou depois do teto sai na execução seguinte
    expect((await rodarUma()).corpo.sent).toBe(10);
  });
});

describe("orçamento de tempo da execução", () => {
  it("passou do orçamento: o resto fica para a próxima execução, sem marcar", async () => {
    montar(Array.from({ length: 6 }, (_, i) => atendimento(`a-${i}`, "loja-a", 10 + i)));
    state.send.mockImplementation(async () => {
      // este envio demorou além do orçamento de 45 s
      vi.setSystemTime(new Date(Date.now() + 50_000));
      return { sent: true };
    });
    const { status, corpo } = await rodarUma();
    expect(status).toBe(200);
    expect(corpo.sent).toBe(1);
    expect(corpo.adiados).toBe(5);
    // o resto segue na fila
    state.send.mockResolvedValue({ sent: true });
    const segunda = await rodarUma();
    expect(segunda.corpo.sent).toBe(5);
  });
});

describe("erros", () => {
  it("falha ao ler a fila: 503, nada sai", async () => {
    state.sb = makeSupabaseMock(
      { appointments: [atendimento("a-1", "loja-a")], idempotency_keys: [] },
      {
        gravar: true,
        unicas: { idempotency_keys: ["key"] },
        erros: { "appointments.select": { code: "XX000", message: "falha sintética" } },
      },
    );
    const { status, corpo } = await rodarUma();
    expect(status).toBe(503);
    expect(corpo.ok).toBe(false);
    expect(state.send).not.toHaveBeenCalled();
  });

  it("falha ao reservar: o pedido não sai e a rotina avisa", async () => {
    state.sb = makeSupabaseMock(
      { appointments: [atendimento("a-1", "loja-a")], idempotency_keys: [] },
      {
        gravar: true,
        unicas: { idempotency_keys: ["key"] },
        erros: { "appointments.update": { code: "XX000", message: "falha sintética" } },
      },
    );
    const { status, corpo } = await rodarUma();
    expect(status).toBe(503);
    expect(corpo.recoveryRequired).toBe(1);
    expect(state.send).not.toHaveBeenCalled();
  });
});
