/**
 * Rota POST/DELETE /api/shops/:shopId/whatsapp/evolution (criar e excluir a
 * instância) por COMPORTAMENTO (correção 11): auth-api.server.ts REAL inteiro
 * (requireApiAuth, assertShopOwner, withApiError, withIdempotency); só a borda
 * externa é simulada — o createClient do Supabase (token → usuário, posse por
 * loja), a tabela idempotency_keys no mock único estrito e a central do
 * WhatsApp (createEvolutionInstance/deleteEvolutionInstance).
 *
 * Concorrência: dois pedidos SIMULTÂNEOS com a mesma chave executam UMA vez
 * (reserva atômica do withIdempotency; o outro recebe 409
 * IDEMPOTENCY_IN_PROGRESS — tests/unit/idempotencia-reserva.test.ts). Com
 * chaves diferentes, a proteção é a cerca de operação da central
 * (EVOLUTION_OPERATION_IN_PROGRESS → 409).
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { makeSupabaseMock } from "../setup/supabase-mock";

const estado = vi.hoisted(() => ({
  sb: null as null | ReturnType<typeof import("../setup/supabase-mock").makeSupabaseMock>,
  tokens: {} as Record<string, string>,
  posse: {} as Record<string, string[]>,
  plano: "FULL",
  criar: vi.fn(),
  excluir: vi.fn(),
  renovar: vi.fn(),
}));

vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => (options: unknown) => ({ options }),
}));
vi.mock("@/lib/infra/logger", () => ({
  logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() },
}));
vi.mock("@/integrations/supabase/client.server", () => ({
  get supabaseAdmin() {
    return estado.sb;
  },
}));
vi.mock("@/lib/atendimento/whatsapp.server", () => ({
  createEvolutionInstance: (...a: unknown[]) => estado.criar(...a),
  deleteEvolutionInstance: (...a: unknown[]) => estado.excluir(...a),
  refreshEvolutionQr: (...a: unknown[]) => estado.renovar(...a),
}));
vi.mock("@supabase/supabase-js", async (importOriginal) => {
  const real = await importOriginal<typeof import("@supabase/supabase-js")>();
  const { makeSupabaseMock } = await import("../setup/supabase-mock");
  return {
    ...real,
    createClient: () => ({
      auth: {
        getClaims: async (token: string) =>
          estado.tokens[token]
            ? { data: { claims: { sub: estado.tokens[token] } }, error: null }
            : { data: null, error: { message: "invalid JWT" } },
      },
      rpc: makeSupabaseMock(
        {},
        {
          rpc: {
            is_shop_primary_owner: (a) => {
              const { _shop_id, _user_id } = a as { _shop_id: string; _user_id: string };
              return (estado.posse[_user_id] ?? []).includes(_shop_id);
            },
          },
        },
      ).rpc,
    }),
  };
});

const LOJA = "3a674076-695b-4c1c-8350-96920ad25824";
const LOJA_B = "9b1f0c2e-4d5a-4b6c-8d7e-0f1a2b3c4d5e";

type Handler = (a: { request: Request; params: { shopId: string } }) => Promise<Response>;
let pedido = 0;
async function chamar(
  metodo: "POST" | "DELETE",
  o: { loja?: string; token?: string | null; chave?: string | null } = {},
) {
  const loja = o.loja ?? LOJA;
  const token = o.token === undefined ? "h.p.token-dono-a" : o.token;
  const chave = o.chave === undefined ? `pedido-${++pedido}` : o.chave;
  const { Route } = await import("@/routes/api/shops/$shopId/whatsapp/evolution/index");
  const h = (Route as unknown as { options: { server: { handlers: Record<string, Handler> } } })
    .options.server.handlers[metodo]!;
  const headers: Record<string, string> = {};
  if (token) headers.authorization = `Bearer ${token}`;
  if (chave) headers["idempotency-key"] = chave;
  return h({
    request: new Request(`https://brizu.test/api/shops/${loja}/whatsapp/evolution`, {
      method: metodo,
      headers,
    }),
    params: { shopId: loja },
  });
}

// aquecimento: a primeira importação da rota (transformação a frio) não entra no tempo de
// um caso. No contêiner ela passou de 5 s e o caso estourado deixava promessa viva
// mexendo no estado compartilhado, o que fazia o caso seguinte receber 404.
beforeAll(async () => {
  await import("@/routes/api/shops/$shopId/whatsapp/evolution/index");
}, 60_000);

beforeEach(() => {
  vi.stubEnv("SUPABASE_URL", "https://supabase.test");
  vi.stubEnv("SUPABASE_PUBLISHABLE_KEY", "chave-publica-de-teste");
  vi.stubEnv("EVOLUTION_API_URL", "https://evolution.test");
  vi.stubEnv("EVOLUTION_API_KEY", "chave-evolution-de-teste");
  estado.tokens = { "h.p.token-dono-a": "dono-a", "h.p.token-dono-b": "dono-b" };
  estado.posse = { "dono-a": [LOJA], "dono-b": [LOJA_B] };
  estado.criar.mockReset().mockResolvedValue({ state: "QR_PENDING" });
  estado.excluir.mockReset().mockResolvedValue({ deleted: true });
  estado.plano = "FULL";
  estado.sb = makeSupabaseMock(
    { idempotency_keys: [] },
    {
      gravar: true,
      unicas: { idempotency_keys: ["key"] },
      rpc: { dz23_plan_state: () => [{ access: estado.plano }] },
    },
  );
});
afterEach(() => vi.unstubAllEnvs());

const chaves = () => (estado.sb!.tabelas.idempotency_keys ?? []).map((l) => l.key);

describe("plano vencido", () => {
  beforeEach(() => {
    estado.plano = "RESTRICTED";
  });

  it("ATAQUE: a dona chama a rota direto para ligar o WhatsApp: 403 e nada feito", async () => {
    const r = await chamar("POST");
    expect(r.status).toBe(403);
    expect(await r.json()).toMatchObject({ error: { code: "PLANO_VENCIDO" } });
    expect(estado.criar).not.toHaveBeenCalled();
    expect(chaves()).toEqual([]);
  });

  it("ATAQUE: pedir o QR code de novo pela rota: 403 e nada feito", async () => {
    const { Route } = await import("@/routes/api/shops/$shopId/whatsapp/evolution/qr");
    const { POST } = (
      Route as unknown as { options: { server: { handlers: Record<string, Handler> } } }
    ).options.server.handlers;
    const r = await POST!({
      request: new Request(`https://brizu.test/api/shops/${LOJA}/whatsapp/evolution/qr`, {
        method: "POST",
        headers: { authorization: "Bearer h.p.token-dono-a" },
      }),
      params: { shopId: LOJA },
    });
    expect(r.status).toBe(403);
    expect(await r.json()).toMatchObject({ error: { code: "PLANO_VENCIDO" } });
    expect(estado.renovar).not.toHaveBeenCalled();
  });

  it("desligar continua livre", async () => {
    expect((await chamar("DELETE")).status).toBe(200);
  });
});

describe.each(["POST", "DELETE"] as const)("%s da instância: sessão e posse reais", (metodo) => {
  const operacao = () => (metodo === "POST" ? estado.criar : estado.excluir);

  it("o dono opera a própria loja, com o próprio usuário", async () => {
    const r = await chamar(metodo);
    expect(r.status).toBe(200);
    expect(operacao()).toHaveBeenCalledWith(LOJA, "dono-a");
  });

  it("sem sessão ou com token forjado: 401, nada feito e nenhuma chave gravada", async () => {
    const sem = await chamar(metodo, { token: null });
    expect(sem.status).toBe(401);
    expect(await sem.json()).toMatchObject({ error: { code: "UNAUTHORIZED" } });
    expect((await chamar(metodo, { token: "h.p.forjado" })).status).toBe(401);
    expect(operacao()).not.toHaveBeenCalled();
    expect(chaves()).toEqual([]);
  });

  it("dono da loja A não opera a loja B: 403, nada feito e nenhuma chave gravada", async () => {
    const r = await chamar(metodo, { loja: LOJA_B });
    expect(r.status).toBe(403);
    expect(await r.json()).toMatchObject({ error: { code: "FORBIDDEN" } });
    expect(operacao()).not.toHaveBeenCalled();
    expect(chaves()).toEqual([]);
  });

  it("reenviar a chave de um pedido do dono sem ser dono não devolve a resposta gravada", async () => {
    expect((await chamar(metodo, { chave: "do-dono" })).status).toBe(200);
    const intruso = await chamar(metodo, { token: "h.p.token-dono-b", chave: "do-dono" });
    expect(intruso.status).toBe(403);
    expect(await intruso.json()).toMatchObject({ error: { code: "FORBIDDEN" } });
    expect((await chamar(metodo, { token: null, chave: "do-dono" })).status).toBe(401);
    expect(operacao()).toHaveBeenCalledTimes(1);
  });

  it("a mesma chave em outra loja opera de novo, com o dono dela (escopo por loja)", async () => {
    await chamar(metodo, { loja: LOJA, chave: "mesma" });
    await chamar(metodo, { loja: LOJA_B, token: "h.p.token-dono-b", chave: "mesma" });
    expect(operacao().mock.calls).toEqual([
      [LOJA, "dono-a"],
      [LOJA_B, "dono-b"],
    ]);
    expect(chaves().sort()).toHaveLength(2);
  });

  it("sem chave de idempotência: 400 e nada feito", async () => {
    expect((await chamar(metodo, { chave: null })).status).toBe(400);
    expect(operacao()).not.toHaveBeenCalled();
  });

  it("repetir a mesma chave devolve a resposta gravada sem operar de novo", async () => {
    const primeira = await chamar(metodo, { chave: "repete" });
    expect(primeira.status).toBe(200);
    const corpo = await primeira.json();
    expect(corpo).toMatchObject({ ok: true });
    const repetida = await chamar(metodo, { chave: "repete" });
    expect(repetida.status).toBe(200);
    expect(await repetida.json()).toEqual(corpo);
    expect(operacao()).toHaveBeenCalledTimes(1);
    const escopo = metodo === "POST" ? "create" : "delete";
    expect(chaves()).toEqual([`wa:evo:${escopo}:${LOJA}:dono-a:repete`]);
  });

  it("409 de operação concorrente é transitório: o retry com a mesma chave opera", async () => {
    for (const erro of [
      "EVOLUTION_OPERATION_IN_PROGRESS:connect",
      "EVOLUTION_OPERATION_SUPERSEDED",
    ]) {
      operacao().mockReset().mockRejectedValueOnce(new Error(erro)).mockResolvedValue({ ok: 1 });
      const chave = `retry-${erro}`;
      const conflito = await chamar(metodo, { chave });
      expect(conflito.status, erro).toBe(409);
      expect(await conflito.json()).toMatchObject({ error: { code: "OPERATION_IN_PROGRESS" } });
      const retry = await chamar(metodo, { chave });
      expect(retry.status, erro).toBe(200);
      expect(operacao(), erro).toHaveBeenCalledTimes(2);
    }
  });

  it("erro inesperado: 500 genérico, sem vazar a mensagem", async () => {
    operacao().mockRejectedValueOnce(new Error("detalhe-privado"));
    const r = await chamar(metodo);
    expect(r.status).toBe(500);
    expect(await r.text()).not.toContain("detalhe-privado");
  });
});

describe("POST: criação", () => {
  it("loja inexistente na central: 404", async () => {
    estado.criar.mockRejectedValueOnce(new Error("SHOP_NOT_FOUND"));
    const r = await chamar("POST");
    expect(r.status).toBe(404);
    expect(await r.json()).toMatchObject({ error: { code: "NOT_FOUND" } });
  });

  it("Evolution não configurada: 503 e nada criado", async () => {
    vi.stubEnv("EVOLUTION_API_KEY", "  ");
    const r = await chamar("POST");
    expect(r.status).toBe(503);
    expect(await r.json()).toMatchObject({ error: { code: "NOT_CONFIGURED" } });
    expect(estado.criar).not.toHaveBeenCalled();
  });

  // Achado por este teste e corrigido no lote E503: o 503 de "Evolution não
  // configurada" é transitório — não fica gravado na chave de idempotência.
  it("503 não configurado é transitório: depois de configurar, a mesma chave cria", async () => {
    vi.stubEnv("EVOLUTION_API_KEY", "");
    expect((await chamar("POST", { chave: "configura-depois" })).status).toBe(503);
    // nenhuma resposta final gravada na chave
    expect(
      (estado.sb!.tabelas.idempotency_keys ?? []).filter((l) => l.response_status != null),
    ).toEqual([]);
    vi.stubEnv("EVOLUTION_API_KEY", "chave-evolution-de-teste");
    const retry = await chamar("POST", { chave: "configura-depois" });
    expect(retry.status).toBe(200);
    expect(estado.criar).toHaveBeenCalledTimes(1);
  });
});

describe("POST e DELETE", () => {
  it("a mesma chave em POST e DELETE da mesma loja não colide (escopos create/delete)", async () => {
    await chamar("POST", { chave: "igual" });
    await chamar("DELETE", { chave: "igual" });
    expect(estado.criar).toHaveBeenCalledTimes(1);
    expect(estado.excluir).toHaveBeenCalledTimes(1);
    expect(chaves().sort()).toEqual(
      [`wa:evo:create:${LOJA}:dono-a:igual`, `wa:evo:delete:${LOJA}:dono-a:igual`].sort(),
    );
  });

  it("loja com id inválido: 400 antes da posse e da operação", async () => {
    for (const metodo of ["POST", "DELETE"] as const) {
      const r = await chamar(metodo, { loja: "nao-e-uuid" });
      expect(r.status, metodo).toBe(400);
    }
    expect(estado.criar).not.toHaveBeenCalled();
    expect(estado.excluir).not.toHaveBeenCalled();
  });
});
