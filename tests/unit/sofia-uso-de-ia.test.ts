import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { makeSupabaseMock } from "../setup/supabase-mock";

/**
 * O que /api/sofia/chat grava em ai_usage_logs, com o streamText de verdade e um provedor falso: quem paga a conta
 * (loja da sessão, nunca a do corpo), quanto foi gasto e se deu erro. A chave que desliga o chat é simulada ligada.
 */
type Banco = ReturnType<typeof makeSupabaseMock>;
const estado = vi.hoisted(() => ({
  sessao: null as null | Banco,
  servidor: null as null | Banco,
  superAdmin: false,
  cotaCheia: false,
  /** O que o provedor faz em cada passo. */
  passos: [] as Array<"texto" | "ferramenta" | "erro" | "sem consumo">,
  chamadasAoModelo: 0,
  /** chaves passadas ao limite de uso */
  contadas: [] as string[],
}));

vi.mock("@/lib/sofia/sofia-telas-internas", () => ({ TELAS_INTERNAS_DA_SOFIA_LIBERADAS: true }));
vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => (opcoes: object) => ({ options: opcoes }),
}));
vi.mock("@supabase/supabase-js", () => ({
  createClient: () =>
    Object.assign(estado.sessao!, {
      auth: { getUser: async () => ({ data: { user: { id: "u-1" } }, error: null }) },
    }),
}));
vi.mock("@/integrations/supabase/client.server", () => ({
  get supabaseAdmin() {
    return estado.servidor;
  },
}));
vi.mock("@/lib/infra/rate-limit.server", async (original) => ({
  ...(await original<typeof import("@/lib/infra/rate-limit.server")>()),
  checkRateLimit: async (chave: string) => {
    estado.contadas.push(chave);
    return { allowed: !(estado.cotaCheia && chave.startsWith("sofia:tenant:")) };
  },
}));
vi.mock("@/lib/sofia/ai/ai-router.server", () => ({
  getModelForTask: () => ({
    providerId: "openai",
    modelId: "modelo-x",
    model: {
      specificationVersion: "v3",
      provider: "openai",
      modelId: "modelo-x",
      supportedUrls: {},
      doStream: async () => {
        const passo = estado.passos[estado.chamadasAoModelo++];
        if (passo === "erro") throw new Error("recusado: conversa da pessoa");
        const conteudo =
          passo === "ferramenta"
            ? [{ type: "tool-call", toolCallId: "t1", toolName: "platform_overview", input: "{}" }]
            : [
                { type: "text-start", id: "1" },
                { type: "text-delta", id: "1", delta: "Olá" },
                { type: "text-end", id: "1" },
              ];
        const partes = [
          { type: "stream-start", warnings: [] },
          ...conteudo,
          {
            type: "finish",
            finishReason: {
              unified: passo === "ferramenta" ? "tool-calls" : "stop",
              raw: undefined,
            },
            usage:
              passo === "sem consumo"
                ? { inputTokens: {}, outputTokens: {} }
                : { inputTokens: { total: 100 }, outputTokens: { total: 10 } },
          },
        ];
        return {
          stream: new ReadableStream({
            start(c) {
              for (const p of partes) c.enqueue(p);
              c.close();
            },
          }),
        };
      },
    },
  }),
}));

type Rota = {
  options: { server: { handlers: { POST: (a: { request: Request }) => Promise<Response> } } };
};
let rota: Rota;
beforeAll(async () => {
  rota = ((await import("@/routes/api/sofia/chat")) as unknown as { Route: Rota }).Route;
}, 60_000);

/** Envia e lê a resposta até o fim (é no fim que o consumo é gravado). */
async function conversar(corpo: object): Promise<number> {
  const r = await rota.options.server.handlers.POST({
    request: new Request("http://localhost/api/sofia/chat", {
      method: "POST",
      headers: { authorization: "Bearer x", "content-type": "application/json" },
      body: JSON.stringify({
        messages: [{ role: "user", parts: [{ type: "text", text: "oi" }] }],
        ...corpo,
      }),
    }),
  });
  await r.text();
  return r.status;
}
const usos = (banco: Banco | null) =>
  banco!.chamadas.filter((c) => c.tabela === "ai_usage_logs").map((c) => c.dados);

const NA_LOJA = { context: "owner", shopId: "loja-h" };
const NA_PLATAFORMA = { context: "platform_admin" };

beforeEach(() => {
  Object.assign(estado, {
    superAdmin: false,
    cotaCheia: false,
    passos: ["texto"],
    chamadasAoModelo: 0,
    contadas: [],
  });
  const banco = () =>
    makeSupabaseMock(
      {
        shops: [
          { id: "loja-h", name: "Studio X", timezone: "America/Sao_Paulo" },
          { id: "loja-alheia", name: "Outra", timezone: "America/Sao_Paulo" },
        ],
        user_roles: [{ user_id: "u-1", role: "super_admin" }],
        shop_members: [{ user_id: "u-1", shop_id: "loja-h", role: "owner" }],
        clients: [],
        professionals: [],
        profiles: [],
        sofia_threads: [{ id: "conversa-alheia", user_id: "u-1", shop_id: "loja-alheia" }],
        sofia_messages: [],
        ai_usage_logs: [],
      },
      {
        gravar: true,
        rpc: {
          my_professional_records: () => ({ data: [], error: null }),
          has_role: () => ({ data: estado.superAdmin, error: null }),
          is_shop_member: () => ({ data: true, error: null }),
          brizu_recurso_liberado: () => ({ data: true, error: null }),
        },
      },
    );
  estado.sessao = banco();
  estado.servidor = banco();
});

describe("consumo de IA do chat interno", () => {
  it("resposta concluída: a loja da sessão, o modelo e os tokens reais, gravados pelo servidor", async () => {
    expect(await conversar(NA_LOJA)).toBe(200);
    expect(usos(estado.servidor)).toEqual([
      expect.objectContaining({
        shop_id: "loja-h",
        user_id: "u-1",
        feature: "sofia_chat",
        provider: "openai",
        model: "modelo-x",
        prompt_tokens: 100,
        completion_tokens: 10,
        total_tokens: 110,
        status: "ok",
        error_message: null,
      }),
    ]);
    // a sessão não tem permissão de escrita na tabela
    expect(usos(estado.sessao)).toEqual([]);
  });

  it.each([
    ["loja alheia no corpo", { context: "owner", shopId: "loja-alheia" }],
    ["conversa de outra loja", { ...NA_LOJA, threadId: "conversa-alheia" }],
    ["plataforma sem ser super_admin", NA_PLATAFORMA],
  ])("%s: 403, sem chamar o modelo e sem gravar nada", async (_caso, corpo) => {
    expect(await conversar(corpo)).toBe(403);
    expect(estado.chamadasAoModelo).toBe(0);
    for (const banco of [estado.servidor!, estado.sessao!])
      expect(banco.chamadas.filter((c) => c.operacao !== "select")).toEqual([]);
  });

  it("provedor que não devolve o consumo: a linha fica sem medida, nunca zero, e a chamada gasta a cota do mês", async () => {
    estado.passos = ["sem consumo"];
    expect(await conversar(NA_LOJA)).toBe(200);
    expect(usos(estado.servidor)).toEqual([
      expect.objectContaining({
        shop_id: "loja-h",
        status: "ok",
        prompt_tokens: null,
        completion_tokens: null,
        total_tokens: null,
      }),
    ]);
    expect(
      estado.contadas.filter((c) => c.startsWith("sofia:tenant:monthly:loja-h:")),
    ).toHaveLength(1);
  });

  it("provedor que falha: grava erro, sem a mensagem dele", async () => {
    estado.passos = ["erro"];
    await conversar(NA_LOJA);
    expect(usos(estado.servidor)).toEqual([
      expect.objectContaining({
        shop_id: "loja-h",
        status: "error",
        total_tokens: null,
        error_message: "Error",
      }),
    ]);
  });

  it("plataforma (sem loja): registra com loja nula, e a falha no 2º passo guarda o gasto do 1º", async () => {
    estado.superAdmin = true;
    estado.passos = ["ferramenta", "erro"];
    expect(await conversar(NA_PLATAFORMA)).toBe(200);
    expect(estado.chamadasAoModelo).toBe(2);
    expect(usos(estado.servidor)).toEqual([
      expect.objectContaining({
        shop_id: null,
        user_id: "u-1",
        status: "error",
        total_tokens: 110,
      }),
    ]);
  });

  it("cota do mês estourada: 429, sem chamar o modelo, e a tentativa fica registrada", async () => {
    estado.cotaCheia = true;
    expect(await conversar(NA_LOJA)).toBe(429);
    expect(estado.chamadasAoModelo).toBe(0);
    expect(usos(estado.servidor)).toEqual([
      expect.objectContaining({ shop_id: "loja-h", status: "error", total_tokens: 0 }),
    ]);
  });
});
