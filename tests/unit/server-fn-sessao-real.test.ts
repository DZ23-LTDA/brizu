/**
 * Sessão REAL nas server functions (correção 11): createServerFn e o
 * middleware requireSupabaseAuth de produção, executados como o servidor faz
 * (`__executeServer` dentro do contexto da requisição — o mesmo caminho de
 * tests/unit/server-fn-validator.test.ts). Só a borda externa é simulada: o
 * cliente do Supabase (getClaims resolve o token conhecido; as consultas vão
 * ao mock único) e o acessor getRequest do framework. Prova que, sem sessão
 * válida, o handler nem começa, e que o middleware de produção aceita a sessão
 * válida.
 *
 * Limite deste ambiente: sem o plugin do Vite, o executor roda os middlewares
 * mas não chega ao handler das funções do app (a resposta volta sem `result`).
 * Por isso aqui só se prova a barreira de sessão; o uso do userId pelo handler
 * (checagem de dono, argumentos das RPCs) é provado em
 * tests/unit/configurar-loja-comportamento.test.ts.
 */
import { runWithStartContext } from "@tanstack/start-storage-context";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { makeSupabaseMock } from "../setup/supabase-mock";

const estado = vi.hoisted(() => ({
  tokens: {} as Record<string, string>,
  sb: null as null | ReturnType<typeof import("../setup/supabase-mock").makeSupabaseMock>,
  clientesCriados: 0,
  request: null as null | Request,
}));

// borda do framework: o acessor da requisição atual devolve a do teste (fora
// de um servidor HTTP não há evento h3); a lógica do middleware segue real
vi.mock("@tanstack/react-start/server", async (importOriginal) => {
  const real = await importOriginal<typeof import("@tanstack/react-start/server")>();
  return { ...real, getRequest: () => estado.request };
});

vi.mock("@supabase/supabase-js", async (importOriginal) => {
  const real = await importOriginal<typeof import("@supabase/supabase-js")>();
  return {
    ...real,
    createClient: () => {
      estado.clientesCriados++;
      return {
        auth: {
          getClaims: async (token: string) =>
            estado.tokens[token]
              ? { data: { claims: { sub: estado.tokens[token] } }, error: null }
              : { data: null, error: { message: "invalid JWT" } },
        },
        from: (t: string) => estado.sb!.from(t),
        rpc: (n: string, a?: unknown) => estado.sb!.rpc(n, a),
      };
    },
  };
});
vi.mock("@/lib/infra/logger", () => ({
  logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() },
}));
vi.mock("@/lib/infra/rate-limit.server", () => ({
  checkRateLimit: async () => ({ allowed: true }),
}));

import {
  aplicarModeloExpediente,
  criarServicosIniciais,
  ligarAgendamentoOnline,
  montarEquipeInicial,
} from "@/lib/loja/configurar-loja.functions";

const LOJA = "3a674076-695b-4c1c-8350-96920ad25824";
const DONO = "dono-1";
const TOKEN_DONO = "h.p.token-dono";
const TOKEN_OUTRO = "h.p.token-outro";

type Execucao = { result: unknown; error: unknown };
function noServidor(fn: unknown, data: unknown, token: string | null): Promise<Execucao> {
  estado.request = new Request("http://localhost/_serverFn/teste", {
    method: "POST",
    headers: token === null ? {} : { authorization: `Bearer ${token}` },
  });
  const contexto = {
    request: estado.request,
    startOptions: {},
    contextAfterGlobalMiddlewares: {},
    executedRequestMiddlewares: new Set(),
  };
  return runWithStartContext(contexto as never, () =>
    (fn as { __executeServer: (o: object) => Promise<Execucao> }).__executeServer({
      data,
      method: "POST",
      context: {},
    }),
  );
}
const mensagem = (e: unknown) => (e instanceof Error ? e.message : String(e));

beforeEach(() => {
  vi.stubEnv("SUPABASE_URL", "https://supabase.test");
  vi.stubEnv("SUPABASE_PUBLISHABLE_KEY", "chave-publica-de-teste");
  estado.tokens = { [TOKEN_DONO]: DONO, [TOKEN_OUTRO]: "outro-usuario" };
  estado.clientesCriados = 0;
  estado.sb = makeSupabaseMock(
    {
      shops: [{ id: LOJA, owner_id: DONO, business_type: "barbearia" }],
      business_hours: [],
    },
    {
      gravar: true,
      rpc: {
        brizu_assistente_servicos: () => 1,
        brizu_assistente_equipe: () => ({ vinculos: 1, nao_criados: [] }),
        brizu_assistente_publicar: () => ({ ligado: true }),
      },
    },
  );
});
afterEach(() => vi.unstubAllEnvs());

const CHAMADAS = [
  ["aplicarModeloExpediente", aplicarModeloExpediente, { shopId: LOJA, modelo: "ter-sab" }],
  [
    "criarServicosIniciais",
    criarServicosIniciais,
    { shopId: LOJA, servicos: [{ nome: "Corte", duracao: 30, preco: 50 }] },
  ],
  [
    "montarEquipeInicial",
    montarEquipeInicial,
    { shopId: LOJA, euAtendo: true, nomeDono: "Ana", outros: [] },
  ],
  ["ligarAgendamentoOnline", ligarAgendamentoOnline, { shopId: LOJA }],
] as const;

describe("assistente: o middleware de sessão real roda antes do handler", () => {
  it.each(CHAMADAS)(
    "%s sem cabeçalho de sessão: recusada, nada lido nem gravado",
    async (_n, fn, data) => {
      const r = await noServidor(fn, data, null);
      expect(mensagem(r.error)).toMatch(/Unauthorized: No authorization header/);
      expect(estado.sb!.chamadas).toEqual([]);
      expect(estado.sb!.chamadasRpc).toEqual([]);
    },
  );

  it.each(CHAMADAS)("%s com token inválido ou malformado: recusada", async (_n, fn, data) => {
    for (const token of ["h.p.forjado", "nao-e-jwt"]) {
      const r = await noServidor(fn, data, token);
      expect(mensagem(r.error), token).toMatch(/Unauthorized: Invalid token/);
    }
    expect(estado.sb!.chamadas).toEqual([]);
    expect(estado.sb!.chamadasRpc).toEqual([]);
  });

  it.each(CHAMADAS)(
    "%s com sessão válida: passa pelo middleware real (token conferido)",
    async (_n, fn, data) => {
      const r = await noServidor(fn, data, TOKEN_DONO);
      expect(r.error).toBeUndefined();
      // o middleware criou o cliente com o token e conferiu as claims
      expect(estado.clientesCriados).toBe(1);
    },
  );
});
