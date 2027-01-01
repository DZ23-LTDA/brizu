/**
 * Rota PATCH/DELETE /api/shops/:shopId/whatsapp/meta (salvar e remover as credenciais da Meta) por
 * COMPORTAMENTO: auth-api.server.ts REAL inteiro (requireApiAuth, assertShopOwner, withApiError,
 * withIdempotency); só a borda externa é simulada: o createClient do Supabase (token -> usuário, posse por
 * loja), a tabela idempotency_keys no mock estrito e a central do WhatsApp (saveMetaCredentials,
 * removeMeta). O schema do corpo (metaCredentialsSchema) é o real.
 *
 * Quem pode: só a DONA PRINCIPAL da loja (is_shop_primary_owner). Administradora, gerente, recepção,
 * profissional (sessão válida, mas sem a posse), a dona de OUTRA loja e quem não tem sessão são negados,
 * e nada é gravado nem apagado. O PUT que existia "para o stub" saiu (M10, lote C): a rota só tem PATCH e DELETE.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { makeSupabaseMock } from "../setup/supabase-mock";

const estado = vi.hoisted(() => ({
  sb: null as null | ReturnType<typeof import("../setup/supabase-mock").makeSupabaseMock>,
  tokens: {} as Record<string, string>,
  posse: {} as Record<string, string[]>,
  plano: "FULL",
  salvar: vi.fn(),
  remover: vi.fn(),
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
vi.mock("@/lib/atendimento/whatsapp.server", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/atendimento/whatsapp.server")>();
  return {
    ...real, // o metaCredentialsSchema real: o 400 do corpo é provado com o schema de produção
    saveMetaCredentials: (...a: unknown[]) => estado.salvar(...a),
    removeMeta: (...a: unknown[]) => estado.remover(...a),
  };
});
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
const CORPO = {
  phoneNumberId: "123456789",
  wabaId: "987654321",
  accessToken: "token-de-teste-0123",
};

type Handler = (a: { request: Request; params: { shopId: string } }) => Promise<Response>;
type Metodo = "PATCH" | "DELETE";
let pedido = 0;

async function rota() {
  const { Route } = await import("@/routes/api/shops/$shopId/whatsapp/meta/index");
  return (Route as unknown as { options: { server: { handlers: Record<string, Handler> } } })
    .options.server.handlers;
}

async function chamar(
  metodo: Metodo,
  o: { loja?: string; token?: string | null; chave?: string | null; corpo?: unknown } = {},
) {
  const loja = o.loja ?? LOJA;
  const token = o.token === undefined ? "h.p.dona-a" : o.token;
  const chave = o.chave === undefined ? `pedido-${++pedido}` : o.chave;
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (token) headers.authorization = `Bearer ${token}`;
  if (chave) headers["idempotency-key"] = chave;
  const corpo =
    metodo === "PATCH" ? JSON.stringify(o.corpo === undefined ? CORPO : o.corpo) : undefined;
  return (await rota())[metodo]!({
    request: new Request(`https://brizu.test/api/shops/${loja}/whatsapp/meta`, {
      method: metodo,
      headers,
      body: corpo,
    }),
    params: { shopId: loja },
  });
}

beforeAll(async () => {
  await rota();
}, 60_000);

beforeEach(() => {
  vi.stubEnv("SUPABASE_URL", "https://supabase.test");
  vi.stubEnv("SUPABASE_PUBLISHABLE_KEY", "chave-publica-de-teste");
  estado.tokens = {
    "h.p.dona-a": "dona-a",
    "h.p.dona-b": "dona-b",
    "h.p.admin-a": "admin-a",
    "h.p.gerente-a": "gerente-a",
    "h.p.recepcao-a": "recepcao-a",
    "h.p.profissional-a": "profissional-a",
  };
  // só a dona principal tem a posse; as demais têm sessão válida, mas is_shop_primary_owner devolve falso
  estado.posse = { "dona-a": [LOJA], "dona-b": [LOJA_B] };
  estado.salvar.mockReset().mockResolvedValue({ state: "CONNECTED" });
  estado.remover.mockReset().mockResolvedValue({ state: "NOT_CONFIGURED" });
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

const operacao = (m: Metodo) => (m === "PATCH" ? estado.salvar : estado.remover);
const chaves = () => (estado.sb!.tabelas.idempotency_keys ?? []).map((l) => l.key);

describe("plano vencido", () => {
  beforeEach(() => {
    estado.plano = "RESTRICTED";
  });

  it("ATAQUE: a dona chama a rota direto para ligar o WhatsApp: 403 e nada feito", async () => {
    const r = await chamar("PATCH");
    expect(r.status).toBe(403);
    expect(await r.json()).toMatchObject({ error: { code: "PLANO_VENCIDO" } });
    expect(estado.salvar).not.toHaveBeenCalled();
    expect(chaves()).toEqual([]);
  });

  it("desligar continua livre", async () => {
    expect((await chamar("DELETE")).status).toBe(200);
  });
});

describe("a rota não tem mais o PUT do stub", () => {
  it("só PATCH e DELETE", async () => {
    expect(Object.keys(await rota()).sort()).toEqual(["DELETE", "PATCH"]);
  });
});

describe.each(["PATCH", "DELETE"] as const)("%s: quem pode e quem não pode", (metodo) => {
  it("a dona principal opera a própria loja, com o próprio usuário", async () => {
    const r = await chamar(metodo);
    expect(r.status).toBe(200);
    expect(await r.json()).toMatchObject({ ok: true });
    if (metodo === "PATCH") {
      expect(estado.salvar).toHaveBeenCalledWith(LOJA, CORPO, "dona-a");
    } else {
      expect(estado.remover).toHaveBeenCalledWith(LOJA, "dona-a");
    }
  });

  it.each([
    ["administradora", "h.p.admin-a"],
    ["gerente", "h.p.gerente-a"],
    ["recepção", "h.p.recepcao-a"],
    ["profissional", "h.p.profissional-a"],
    ["dona de outra loja", "h.p.dona-b"],
  ])("%s: 403, nada gravado, nenhuma chave de idempotência", async (_papel, token) => {
    const r = await chamar(metodo, { token });
    expect(r.status).toBe(403);
    expect(await r.json()).toMatchObject({ error: { code: "FORBIDDEN" } });
    expect(operacao(metodo)).not.toHaveBeenCalled();
    expect(chaves()).toEqual([]);
  });

  it("sem sessão ou com token forjado: 401, nada feito", async () => {
    const sem = await chamar(metodo, { token: null });
    expect(sem.status).toBe(401);
    expect(await sem.json()).toMatchObject({ error: { code: "UNAUTHORIZED" } });
    expect((await chamar(metodo, { token: "h.p.forjado" })).status).toBe(401);
    expect(operacao(metodo)).not.toHaveBeenCalled();
    expect(chaves()).toEqual([]);
  });

  it("loja com identificador inválido: 400, nada feito", async () => {
    const r = await chamar(metodo, { loja: "nao-e-uuid" });
    expect(r.status).toBe(400);
    expect(operacao(metodo)).not.toHaveBeenCalled();
  });

  it("sem chave de idempotência: 400 e nada feito", async () => {
    expect((await chamar(metodo, { chave: null })).status).toBe(400);
    expect(operacao(metodo)).not.toHaveBeenCalled();
  });

  it("repetir a mesma chave devolve a resposta gravada sem operar de novo", async () => {
    const primeira = await chamar(metodo, { chave: "repete" });
    const repetida = await chamar(metodo, { chave: "repete" });
    expect(repetida.status).toBe(200);
    expect(await repetida.json()).toEqual(await primeira.json());
    expect(operacao(metodo)).toHaveBeenCalledTimes(1);
  });

  it("a chave de uma pessoa sem a posse não devolve a resposta gravada da dona", async () => {
    expect((await chamar(metodo, { chave: "da-dona" })).status).toBe(200);
    const intruso = await chamar(metodo, { token: "h.p.admin-a", chave: "da-dona" });
    expect(intruso.status).toBe(403);
    expect(operacao(metodo)).toHaveBeenCalledTimes(1);
  });
});

describe("PATCH: o corpo", () => {
  it.each([
    ["vazio", {}],
    ["phoneNumberId curto", { ...CORPO, phoneNumberId: "123" }],
    ["sem wabaId", { phoneNumberId: "123456789" }],
    ["token curto demais", { ...CORPO, accessToken: "curto" }],
  ])("%s: 400 INVALID_REQUEST e nada gravado", async (_nome, corpo) => {
    const r = await chamar("PATCH", { corpo });
    expect(r.status).toBe(400);
    expect(await r.json()).toMatchObject({ error: { code: "INVALID_REQUEST" } });
    expect(estado.salvar).not.toHaveBeenCalled();
  });

  it("sem token novo (campo vazio mantém o atual): grava só o número e a WABA", async () => {
    const corpo = { phoneNumberId: "123456789", wabaId: "987654321" };
    expect((await chamar("PATCH", { corpo })).status).toBe(200);
    expect(estado.salvar).toHaveBeenCalledWith(LOJA, corpo, "dona-a");
  });
});
