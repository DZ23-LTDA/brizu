import { afterEach, describe, expect, it, vi } from "vitest";
import { makeSupabaseMock } from "../setup/supabase-mock";

// Reserva atômica de idempotência (src/lib/quest/auth-api.server.ts e migração
// 20261124001650). Antes, requireIdempotencyKey fazia select e depois insert, e
// quem PERDIA o insert executava mesmo assim: duas chamadas simultâneas com a
// mesma chave rodavam a operação duas vezes (achado da sessão C11, sync do
// Google Agenda). O mock único reproduz o DEFAULT created_at e as funções
// brizu_idempotencia_renovar/retomar com o relógio do teste.

vi.mock("@/integrations/supabase/client.server", () => ({ supabaseAdmin: {} }));
vi.mock("@/lib/infra/logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

const {
  withIdempotency,
  requireIdempotencyKey,
  storeIdempotentResponse,
  IDEMPOTENCIA_PRAZO_S,
  IDEMPOTENCIA_RENOVACAO_MS,
  IDEMPOTENCIA_ESPERA_AO_PARAR_MS,
} = await import("@/lib/quest/auth-api.server");

afterEach(() => vi.useRealTimers());

type Linha = Record<string, unknown>;

function contexto(
  linhas: Linha[] = [],
  extra: {
    erros?: Record<string, { message: string; code?: string }>;
    vazios?: string[];
    rpc?: Record<string, (args: unknown) => unknown>;
  } = {},
) {
  const sb = makeSupabaseMock(
    { idempotency_keys: linhas },
    { gravar: true, unicas: { idempotency_keys: ["key"] }, ...extra },
  );
  const ctx = { userId: "u1", claims: {}, supabase: sb, admin: sb } as never;
  return { ctx, sb, tabela: () => sb.tabelas.idempotency_keys ?? [] };
}

const pedido = (chave = "k1", corpo?: string) =>
  new Request("http://localhost/api/x", {
    method: "POST",
    headers: { "Idempotency-Key": chave },
    ...(corpo === undefined ? {} : { body: corpo }),
  });

const ok =
  (body: unknown = { ok: true }) =>
  async () => ({ status: 200, body });
const haSegundos = (s: number) => new Date(Date.now() - s * 1000).toISOString();

describe("reserva atômica de idempotência", () => {
  it("duas chamadas simultâneas com a mesma chave: a operação roda UMA vez; a outra recebe 409 em andamento", async () => {
    const { ctx } = contexto();
    let liberar!: () => void;
    const barreira = new Promise<void>((r) => (liberar = r));
    const run = vi.fn(async () => {
      await barreira;
      return { status: 200, body: { ok: true } };
    });
    const a = withIdempotency(ctx, pedido(), "escopo", run);
    const b = withIdempotency(ctx, pedido(), "escopo", run);
    // a perdedora responde sozinha (não espera a barreira): 409 antes de liberar
    const primeira = await Promise.race([a, b]);
    expect(primeira.status).toBe(409);
    liberar();
    const [ra, rb] = await Promise.all([a, b]);
    expect([ra.status, rb.status].sort()).toEqual([200, 409]);
    expect(run).toHaveBeenCalledTimes(1);
    expect(primeira.headers.get("retry-after")).toBe("2");
    expect(await primeira.json()).toMatchObject({ error: { code: "IDEMPOTENCY_IN_PROGRESS" } });
  });

  it("repetição depois de terminar: devolve a resposta gravada sem executar de novo", async () => {
    const { ctx, tabela } = contexto();
    const run = vi.fn(ok({ v: 1 }));
    await withIdempotency(ctx, pedido(), "escopo", run);
    const r = await withIdempotency(ctx, pedido(), "escopo", run);
    expect(await r.json()).toEqual({ v: 1 });
    expect(run).toHaveBeenCalledTimes(1);
    expect(tabela()).toEqual([
      expect.objectContaining({
        key: "escopo:u1:k1",
        response_status: 200,
        response_body: { v: 1 },
      }),
    ]);
  });

  it("resposta transitória: solta a reserva e a repetição executa de novo", async () => {
    const { ctx, tabela } = contexto();
    const run = vi
      .fn()
      .mockResolvedValueOnce({ status: 409, body: { busy: true }, transitoria: true })
      .mockResolvedValueOnce({ status: 200, body: { feito: true } });
    expect((await withIdempotency(ctx, pedido(), "escopo", run)).status).toBe(409);
    expect(tabela()).toEqual([]);
    expect((await withIdempotency(ctx, pedido(), "escopo", run)).status).toBe(200);
    expect(run).toHaveBeenCalledTimes(2);
  });

  it("exceção na operação: solta a reserva, propaga o erro, e a repetição executa de novo", async () => {
    const { ctx, tabela } = contexto();
    const run = vi.fn().mockRejectedValueOnce(new Error("falhou")).mockResolvedValueOnce({
      status: 200,
      body: {},
    });
    await expect(withIdempotency(ctx, pedido(), "escopo", run)).rejects.toThrow("falhou");
    expect(tabela()).toEqual([]);
    expect((await withIdempotency(ctx, pedido(), "escopo", run)).status).toBe(200);
  });

  it.each([
    ["erro do banco", { erros: { "idempotency_keys.update": { message: "falha" } } }],
    ["ACK vazio (nenhuma linha gravada)", { vazios: ["idempotency_keys.update"] }],
  ])(
    "resposta não gravada (%s): solta a reserva e a repetição executa (sem esperar o prazo)",
    async (_nome, extra) => {
      const { ctx, tabela } = contexto([], extra);
      const run = vi.fn(ok());
      expect((await withIdempotency(ctx, pedido(), "escopo", run)).status).toBe(200);
      expect(tabela()).toEqual([]);
      expect((await withIdempotency(ctx, pedido(), "escopo", run)).status).toBe(200);
      expect(run).toHaveBeenCalledTimes(2);
    },
  );

  it("reserva recente sem resposta (outra requisição executando): em andamento, sem retomar", async () => {
    const criada = haSegundos(30);
    const { ctx, tabela } = contexto([
      { key: "escopo:u1:k1", scope: "escopo", created_at: criada, reserva_dono: "dono-a" },
    ]);
    expect(await requireIdempotencyKey(ctx, pedido(), "escopo")).toEqual({
      tipo: "em_andamento",
      key: "escopo:u1:k1",
    });
    expect(tabela()[0]).toMatchObject({ created_at: criada, reserva_dono: "dono-a" });
  });

  it("reserva abandonada (sem renovação além do prazo): retoma como NOVO dono e executa", async () => {
    const antiga = haSegundos(IDEMPOTENCIA_PRAZO_S + 10);
    const { ctx, tabela } = contexto([
      { key: "escopo:u1:k1", scope: "escopo", created_at: antiga, reserva_dono: "dono-morto" },
    ]);
    const r = await requireIdempotencyKey(ctx, pedido(), "escopo");
    expect(r.tipo).toBe("dono");
    const dono = (r as { dono: string }).dono;
    expect(dono).not.toBe("dono-morto");
    expect(tabela()[0]!.reserva_dono).toBe(dono);
    expect(Date.parse(String(tabela()[0]!.created_at))).toBeGreaterThan(Date.parse(antiga));
  });

  it("dono antigo depois da retomada: não grava nem solta por cima do novo dono", async () => {
    const antiga = haSegundos(IDEMPOTENCIA_PRAZO_S + 10);
    const { ctx, tabela } = contexto([
      { key: "escopo:u1:k1", scope: "escopo", created_at: antiga, reserva_dono: "dono-velho" },
    ]);
    const novo = await requireIdempotencyKey(ctx, pedido(), "escopo");
    expect(await storeIdempotentResponse(ctx, "escopo:u1:k1", "dono-velho", 200, { v: 1 })).toBe(
      false,
    );
    expect(tabela()[0]!.response_status ?? null).toBeNull();
    expect(tabela()[0]!.reserva_dono).toBe((novo as { dono: string }).dono);
  });

  it("dono VIVO que demora mais que o prazo: renova a reserva, ninguém retoma, e grava no fim", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "Date"] });
    vi.setSystemTime(new Date("2026-11-30T12:00:00Z"));
    const { ctx, tabela } = contexto();
    let liberar!: () => void;
    const barreira = new Promise<void>((r) => (liberar = r));
    const run = vi.fn(async () => {
      await barreira;
      return { status: 200, body: { longo: true } };
    });
    const a = withIdempotency(ctx, pedido(), "escopo", run);
    await vi.waitFor(() => expect(run).toHaveBeenCalledTimes(1));
    const inicio = tabela()[0]!.created_at;
    // passa MAIS que o prazo, em passos menores que a renovação
    for (let i = 0; i < 6; i++) await vi.advanceTimersByTimeAsync(IDEMPOTENCIA_RENOVACAO_MS);
    expect(Date.parse(String(tabela()[0]!.created_at))).toBeGreaterThan(Date.parse(String(inicio)));
    // uma repetição agora NÃO retoma: o dono está vivo
    const b = await withIdempotency(ctx, pedido(), "escopo", run);
    expect(b.status).toBe(409);
    liberar();
    expect((await a).status).toBe(200);
    expect(run).toHaveBeenCalledTimes(1);
    expect(tabela()[0]).toMatchObject({ response_status: 200, response_body: { longo: true } });
  });

  it("renovação que VALE no banco mas cuja resposta se perde: as próximas renovam, ninguém retoma", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "Date"] });
    vi.setSystemTime(new Date("2026-11-30T12:00:00Z"));
    const ref: { tabelas?: Record<string, Linha[]> } = {};
    // o banco renova (como a função real) e a resposta "se perde" (erro para o app)
    const renovar = (args: unknown) => {
      const a = args as { _key: string; _dono: string };
      const l = ref.tabelas!.idempotency_keys!.find(
        (r) => r.key === a._key && r.reserva_dono === a._dono && r.response_status == null,
      );
      if (l) l.created_at = new Date().toISOString();
      return { data: null, error: { message: "conexão caiu na volta" } };
    };
    const { ctx, sb, tabela } = contexto([], { rpc: { brizu_idempotencia_renovar: renovar } });
    ref.tabelas = sb.tabelas as Record<string, Linha[]>;
    let liberar!: () => void;
    const barreira = new Promise<void>((r) => (liberar = r));
    const run = vi.fn(async () => {
      await barreira;
      return { status: 200, body: { ok: true } };
    });
    const a = withIdempotency(ctx, pedido(), "escopo", run);
    await vi.waitFor(() => expect(run).toHaveBeenCalledTimes(1));
    for (let i = 0; i < 6; i++) await vi.advanceTimersByTimeAsync(IDEMPOTENCIA_RENOVACAO_MS);
    expect((await withIdempotency(ctx, pedido(), "escopo", run)).status).toBe(409);
    liberar();
    expect((await a).status).toBe(200);
    expect(run).toHaveBeenCalledTimes(1);
    expect(tabela()[0]).toMatchObject({ response_status: 200 });
  });

  it("gravação da resposta falha uma vez: insiste e grava (não solta a reserva)", async () => {
    const { ctx, sb, tabela } = contexto();
    const original = sb.from.bind(sb);
    let falhas = 1;
    (sb as { from: (t: string) => unknown }).from = (t: string) => {
      const b = original(t) as { update: (...x: unknown[]) => unknown };
      if (t !== "idempotency_keys") return b;
      const upd = b.update.bind(b);
      b.update = (...x: unknown[]) => {
        if (falhas-- > 0) {
          const falho = { data: null, error: { message: "passageiro" } };
          const cadeia: Record<string, unknown> = {};
          for (const m of ["eq", "is", "select"]) cadeia[m] = () => cadeia;
          cadeia.then = (f: (v: unknown) => unknown) => Promise.resolve(falho).then(f);
          return cadeia;
        }
        return upd(...x);
      };
      return b;
    };
    const run = vi.fn(ok({ v: 2 }));
    expect((await withIdempotency(ctx, pedido(), "escopo", run)).status).toBe(200);
    expect(tabela()).toEqual([
      expect.objectContaining({ response_status: 200, response_body: { v: 2 } }),
    ]);
  });
  it.each([
    ["com erro", () => ({ data: null, error: { message: "falhou" } })],
    ["travada (nunca responde)", () => new Promise(() => {})],
  ])(
    "renovação %s: a operação termina, a resposta sai (sem ficar presa) e é gravada",
    async (_nome, renovar) => {
      vi.useFakeTimers({
        toFake: ["setInterval", "clearInterval", "setTimeout", "clearTimeout", "Date"],
      });
      vi.setSystemTime(new Date("2026-11-30T12:00:00Z"));
      const { ctx, tabela } = contexto([], { rpc: { brizu_idempotencia_renovar: renovar } });
      let liberar!: () => void;
      const barreira = new Promise<void>((r) => (liberar = r));
      const run = vi.fn(async () => {
        await barreira;
        return { status: 200, body: { feito: true } };
      });
      const a = withIdempotency(ctx, pedido(), "escopo", run);
      await vi.advanceTimersByTimeAsync(IDEMPOTENCIA_RENOVACAO_MS + 1);
      liberar();
      // no máximo a espera ao parar: a resposta não fica presa na renovação
      await vi.advanceTimersByTimeAsync(IDEMPOTENCIA_ESPERA_AO_PARAR_MS + 1);
      expect((await a).status).toBe(200);
      expect(run).toHaveBeenCalledTimes(1);
      expect(tabela()[0]).toMatchObject({ response_status: 200, response_body: { feito: true } });
    },
  );

  it("banco não grava a reserva (erro que não é conflito): 503, sem executar", async () => {
    const { ctx } = contexto([], {
      erros: { "idempotency_keys.insert": { message: "conexão caiu" } },
    });
    const run = vi.fn(ok());
    await expect(withIdempotency(ctx, pedido(), "escopo", run)).rejects.toMatchObject({
      status: 503,
      code: "IDEMPOTENCY_UNAVAILABLE",
    });
    expect(run).not.toHaveBeenCalled();
  });

  it("reserva inserida sem confirmação da linha (ACK vazio): 503, sem executar, e tenta limpar a linha", async () => {
    const { ctx, sb } = contexto([], { vazios: ["idempotency_keys.insert"] });
    const run = vi.fn(ok());
    await expect(withIdempotency(ctx, pedido(), "escopo", run)).rejects.toMatchObject({
      status: 503,
    });
    expect(run).not.toHaveBeenCalled();
    expect(sb.chamadas.some((c) => c.operacao === "delete")).toBe(true);
  });

  it("sem chave ou chave inválida: 400, sem tocar no banco", async () => {
    const { ctx, sb } = contexto();
    for (const h of [undefined, "com espaço", "x".repeat(201)]) {
      const req = new Request("http://localhost/api/x", {
        method: "POST",
        headers: h === undefined ? {} : { "Idempotency-Key": h },
      });
      await expect(requireIdempotencyKey(ctx, req, "escopo")).rejects.toMatchObject({
        status: 400,
      });
    }
    expect(sb.chamadas).toEqual([]);
    expect(sb.chamadasRpc).toEqual([]);
  });
});

describe("chave por usuário e impressão digital do pedido", () => {
  it("OUTRO usuário com a mesma Idempotency-Key: executa a dele, nunca recebe a resposta do primeiro", async () => {
    const { ctx, sb, tabela } = contexto();
    const ctx2 = { userId: "u2", claims: {}, supabase: sb, admin: sb } as never;
    await withIdempotency(ctx, pedido(), "escopo", ok({ de: "u1" }));
    const r = await withIdempotency(ctx2, pedido(), "escopo", ok({ de: "u2" }));
    expect(await r.json()).toEqual({ de: "u2" });
    expect(
      tabela()
        .map((l) => l.key)
        .sort(),
    ).toEqual(["escopo:u1:k1", "escopo:u2:k1"]);
  });

  it("mesma chave com OUTRO corpo: 422 IDEMPOTENCY_KEY_REUSED, sem executar nem devolver a resposta gravada", async () => {
    const { ctx } = contexto();
    await withIdempotency(ctx, pedido("k1", '{"valor":100}'), "escopo", ok({ v: 1 }));
    const run = vi.fn(ok({ v: 2 }));
    await expect(
      withIdempotency(ctx, pedido("k1", '{"valor":999}'), "escopo", run),
    ).rejects.toMatchObject({ status: 422, code: "IDEMPOTENCY_KEY_REUSED" });
    expect(run).not.toHaveBeenCalled();
  });

  it("mesma chave com o MESMO corpo: devolve a resposta gravada (repetição legítima)", async () => {
    const { ctx, tabela } = contexto();
    await withIdempotency(ctx, pedido("k1", '{"valor":100}'), "escopo", ok({ v: 1 }));
    const run = vi.fn(ok({ v: 2 }));
    const r = await withIdempotency(ctx, pedido("k1", '{"valor":100}'), "escopo", run);
    expect(await r.json()).toEqual({ v: 1 });
    expect(run).not.toHaveBeenCalled();
    expect(tabela()[0]!.request_hash).toMatch(/^[0-9a-f]{64}$/);
  });

  it("reserva antiga sem impressão (anterior à 001740): aceita como antes", async () => {
    const { ctx } = contexto([
      { key: "escopo:u1:k1", scope: "escopo", response_status: 200, response_body: { v: 0 } },
    ]);
    const r = await withIdempotency(ctx, pedido("k1", '{"qualquer":1}'), "escopo", ok({ v: 9 }));
    expect(await r.json()).toEqual({ v: 0 });
  });

  it("rota que leu o corpo do pedido original: erro alto, nunca impressão sem o corpo", async () => {
    const { ctx } = contexto();
    const req = pedido("k1", '{"valor":1}');
    await req.json();
    await expect(withIdempotency(ctx, req, "escopo", ok())).rejects.toMatchObject({
      status: 500,
      code: "IDEMPOTENCY_BODY_CONSUMED",
    });
  });
});

describe("transição: reservas gravadas antes da 001740 (chave sem o usuário)", () => {
  const futuro = () => new Date(Date.now() + 3600_000).toISOString();
  const passado = () => new Date(Date.now() - 3600_000).toISOString();

  it("chave antiga COM resposta: 409 IDEMPOTENCY_LEGACY_KEY (conferir antes de repetir), nunca devolve a resposta nem executa", async () => {
    const { ctx } = contexto([
      {
        key: "escopo:k1",
        scope: "escopo",
        response_status: 200,
        response_body: { de: "outra-conta" },
        expires_at: futuro(),
      },
    ]);
    const run = vi.fn(ok());
    await expect(withIdempotency(ctx, pedido(), "escopo", run)).rejects.toMatchObject({
      status: 409,
      code: "IDEMPOTENCY_LEGACY_KEY",
    });
    expect(run).not.toHaveBeenCalled();
  });

  it("chave antiga ainda SEM resposta (executando no código antigo): 409 em andamento, sem executar", async () => {
    const { ctx } = contexto([
      {
        key: "escopo:k1",
        scope: "escopo",
        reserva_dono: "antigo",
        created_at: haSegundos(10),
        expires_at: futuro(),
      },
    ]);
    const run = vi.fn(ok());
    const r = await withIdempotency(ctx, pedido(), "escopo", run);
    expect(r.status).toBe(409);
    expect(run).not.toHaveBeenCalled();
  });

  it("chave antiga VENCIDA: não bloqueia, executa com a chave nova", async () => {
    const { ctx, tabela } = contexto([
      {
        key: "escopo:k1",
        scope: "escopo",
        response_status: 200,
        response_body: {},
        expires_at: passado(),
      },
    ]);
    const r = await withIdempotency(ctx, pedido(), "escopo", ok({ nova: true }));
    expect(await r.json()).toEqual({ nova: true });
    expect(tabela().map((l) => l.key)).toContain("escopo:u1:k1");
  });

  it("chave antiga sem resposta e ABANDONADA (sem renovação além do prazo): segue com a chave nova", async () => {
    const { ctx, tabela } = contexto([
      {
        key: "escopo:k1",
        scope: "escopo",
        reserva_dono: "antigo",
        created_at: haSegundos(IDEMPOTENCIA_PRAZO_S + 30),
        expires_at: futuro(),
      },
    ]);
    const r = await withIdempotency(ctx, pedido(), "escopo", ok({ nova: true }));
    expect(await r.json()).toEqual({ nova: true });
    expect(tabela().map((l) => l.key)).toContain("escopo:u1:k1");
  });

  it("tamanho medido em BYTES: 400 mil caracteres de 3 bytes (1,2 MB) dá 413", async () => {
    const { ctx, tabela } = contexto();
    const multibyte = "€".repeat(400_000);
    await expect(
      withIdempotency(ctx, pedido("k1", multibyte), "escopo", ok()),
    ).rejects.toMatchObject({ status: 413 });
    expect(tabela()).toEqual([]);
  });

  it("Content-Length declarado acima do limite: 413 antes de ler o corpo", async () => {
    const { ctx, tabela } = contexto();
    const req = new Request("http://localhost/api/x", {
      method: "POST",
      headers: { "Idempotency-Key": "k1", "content-length": "5000000" },
      body: "{}",
    });
    await expect(withIdempotency(ctx, req, "escopo", ok())).rejects.toMatchObject({ status: 413 });
    expect(tabela()).toEqual([]);
  });

  it("corpo grande demais: 413, sem reservar", async () => {
    const { ctx, tabela } = contexto();
    const grande = "x".repeat(1_000_001);
    await expect(withIdempotency(ctx, pedido("k1", grande), "escopo", ok())).rejects.toMatchObject({
      status: 413,
    });
    expect(tabela()).toEqual([]);
  });
});
