import { readFileSync } from "node:fs";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

/*
 * Rota da reconciliação das compensações pendentes da Evolution (pg_cron a cada
 * 5 min, migração 20261124002090): fecha sem segredo, só aceita "Bearer
 * CRON_SECRET" e devolve o resumo da rotina.
 */
const estado = vi.hoisted(() => ({
  chamadas: 0,
  resultado: { falhou: false, total: 0, concluidas: 0, ficaram: 0, truncado: false },
  comparacoes: [] as Array<[string, string]>,
}));

vi.mock("@/lib/atendimento/whatsapp.server", () => ({
  reconciliarCompensacoesPendentes: async () => {
    estado.chamadas += 1;
    return estado.resultado;
  },
}));

vi.mock("@/lib/seguranca/assinatura.server", async (importar) => {
  const real = await importar<typeof import("@/lib/seguranca/assinatura.server")>();
  return {
    ...real,
    conferirSegredoDoPedido: (...args: Parameters<typeof real.conferirSegredoDoPedido>) => {
      estado.comparacoes.push([args[1], args[2] ?? ""]);
      return real.conferirSegredoDoPedido(...args);
    },
  };
});

vi.mock("@/lib/infra/rate-limit.server", () => ({
  checkRateLimit: async () => ({ allowed: true, retryAfter: 0 }),
  getClientIp: () => "ip-de-teste",
  tooManyRequests: () => new Response(null, { status: 429 }),
}));

vi.mock("@/lib/infra/logger", () => ({
  logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() },
}));

// Aquecimento: a rota (e o que ela importa: ambiente, assinatura, limite,
// logger) entra aqui, na coleta do arquivo, fora do relógio de 5 s dos casos.
// Importada dentro do primeiro caso, com outro arquivo compilando ao mesmo
// tempo, a carga a frio estourava o prazo (falhava sempre com qualquer outro
// arquivo junto; sozinho passava).
const { Route } = await import("@/routes/api/public/hooks/evolution-compensacoes");
const post = (
  Route.options.server as { handlers: { POST: (c: { request: Request }) => Promise<Response> } }
).handlers.POST;

const chamar = async (auth?: string) => {
  return post({
    request: new Request("https://qa.example.invalid/api/public/hooks/evolution-compensacoes", {
      method: "POST",
      headers: auth ? { authorization: auth } : {},
    }),
  });
};

describe("rota da reconciliação das compensações da Evolution", () => {
  // o caminho completo uma vez, com prazo próprio: carrega também o que a rota
  // só importa dentro do tratador (a reconciliação), antes do primeiro caso
  beforeAll(async () => {
    vi.stubEnv("CRON_SECRET", "segredo-de-teste-cron");
    const r = await chamar("Bearer segredo-de-teste-cron");
    vi.unstubAllEnvs();
    // o aquecimento tem de ter chegado à reconciliação; senão o primeiro caso
    // volta a pagar a carga a frio sem nenhum sinal
    expect(r.status).toBe(200);
    expect(estado.chamadas).toBe(1);
  }, 30_000);

  beforeEach(() => {
    estado.chamadas = 0;
    estado.comparacoes.length = 0;
    estado.resultado = { falhou: false, total: 0, concluidas: 0, ficaram: 0, truncado: false };
    vi.stubEnv("CRON_SECRET", "segredo-de-teste-cron");
  });
  afterEach(() => vi.unstubAllEnvs());

  it("sem o segredo configurado: fecha (503) sem reconciliar", async () => {
    vi.stubEnv("CRON_SECRET", "");
    expect((await chamar("Bearer qualquer")).status).toBe(503);
    expect(estado.chamadas).toBe(0);
  });

  it.each([undefined, "Bearer errado", "Basic segredo-de-teste-cron", "segredo-de-teste-cron"])(
    "sem o Bearer certo (%s): 401 sem reconciliar",
    async (auth) => {
      expect((await chamar(auth)).status).toBe(401);
      expect(estado.chamadas).toBe(0);
      if (auth === "Bearer errado")
        expect(estado.comparacoes).toEqual([["authorization", "segredo-de-teste-cron"]]);
    },
  );

  it("com o Bearer certo: reconcilia e devolve o resumo", async () => {
    estado.resultado = { falhou: false, total: 3, concluidas: 2, ficaram: 1, truncado: false };
    const r = await chamar("Bearer segredo-de-teste-cron");
    expect(r.status).toBe(200);
    expect(await r.json()).toEqual({
      ok: false,
      falhou: false,
      total: 3,
      concluidas: 2,
      ficaram: 1,
      truncado: false,
    });
    expect(estado.chamadas).toBe(1);
  });

  it("fila truncada (lista cheia ou orçamento esgotado): ok falso mesmo sem sobras na rodada", async () => {
    estado.resultado = { falhou: false, total: 20, concluidas: 20, ficaram: 0, truncado: true };
    const r = await chamar("Bearer segredo-de-teste-cron");
    expect(r.status).toBe(200);
    expect(await r.json()).toMatchObject({ ok: false, truncado: true });
  });

  it("fila vazia de fato: ok", async () => {
    const r = await chamar("Bearer segredo-de-teste-cron");
    expect(await r.json()).toMatchObject({ ok: true, truncado: false });
  });

  // o portão de deploy exige a rotina com o comando exato; a prova SQL confere
  // o mesmo MD5 contra o job que a migração agenda (deriva = falha)
  it("o portão de deploy exige a rotina a cada 5 min com o comando exato", () => {
    const portao = readFileSync("supabase/verificacoes/deploy-rotinas-agendadas.sql", "utf8");
    expect(portao).toContain(
      "('brizu-evolution-compensacoes', '*/5 * * * *', '70cbc77169c413ed974479aebcea3d26')",
    );
    expect(portao).toContain("select public.brizu_agendar_reconciliar_evolution();");
    const sql = readFileSync("tests/sql/evolution-compensacao-pendente.sql", "utf8");
    expect(sql).toContain("'70cbc77169c413ed974479aebcea3d26'");
  });

  it("a lista indisponível responde 503", async () => {
    estado.resultado = { falhou: true, total: 0, concluidas: 0, ficaram: 0, truncado: false };
    expect((await chamar("Bearer segredo-de-teste-cron")).status).toBe(503);
  });
});
