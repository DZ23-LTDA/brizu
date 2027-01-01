/**
 * B2: quem pode chamar a prova de posse em lote (POST /api/internal/whatsapp/prova-de-posse).
 * Só o serviço (chave service_role) ou a dona da plataforma (super_admin com segundo fator). A rotina
 * em si é simulada aqui (tem teste próprio); confere-se a porta.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const CHAVE_DO_SERVICO = "chave-service-role-sintetica";
const USUARIO = "00000000-0000-4000-8000-0000000000bb";

const g = vi.hoisted(() => ({ lote: vi.fn() }));

vi.mock("@/integrations/supabase/client.server", () => ({ supabaseAdmin: {} }));
vi.mock("@/lib/config/ambiente.server", () => ({
  lerAmbiente: (k: string) => (k === "SUPABASE_SERVICE_ROLE_KEY" ? CHAVE_DO_SERVICO : undefined),
}));
vi.mock("@/lib/atendimento/prova-em-lote-meta.server", () => ({ provarPosseEmLote: g.lote }));
vi.mock("@/lib/conta/auth-api.server", async (original) => {
  const real = await original<typeof import("@/lib/conta/auth-api.server")>();
  /**
   * Sessão sintética: "Bearer sessao.<papel>.<aal>" vira um usuário com esse papel global (ou nenhum)
   * e esse nível de autenticação; qualquer outro Bearer é token inválido, como na rota real.
   */
  const requireApiAuth = async (request: Request) => {
    const m = /^Bearer sessao\.([a-z_]+)\.(aal[12])$/.exec(
      request.headers.get("authorization") ?? "",
    );
    if (!m) throw real.unauthorized("invalid_token");
    const [, papel, aal] = m;
    const maybeSingle = async () => ({
      data: papel === "super_admin" ? { role: "super_admin" } : null,
      error: null,
    });
    const encadeado = { eq: () => encadeado, maybeSingle };
    return {
      userId: USUARIO,
      claims: { sub: USUARIO, aal },
      supabase: { from: () => ({ select: () => encadeado }) },
      admin: {},
    } as never;
  };
  return { ...real, requireApiAuth };
});

import { Route } from "@/routes/api/internal/whatsapp/prova-de-posse";

type Handler = (c: { request: Request; params: Record<string, string> }) => Promise<Response>;
const post = (Route.options.server as { handlers: { POST: Handler } }).handlers.POST;
const chamar = (authorization: string | null, corpo?: unknown) =>
  post({
    params: {},
    request: new Request("https://brizu.example.invalid/api/internal/whatsapp/prova-de-posse", {
      method: "POST",
      headers: authorization ? { authorization } : {},
      body: corpo === undefined ? undefined : JSON.stringify(corpo),
    }),
  });

beforeEach(() => {
  g.lote.mockReset();
  g.lote.mockResolvedValue({
    conferidas: 0,
    provadas: 0,
    aConfirmar: [],
    proximo: null,
    interrompidaPelaMeta: false,
    voltarDoComeco: false,
    comTokenEmTextoPuro: 0,
  });
});

describe("prova de posse em lote: quem NÃO pode chamar", () => {
  it.each([
    ["sem cabeçalho (anônimo)", null, 401],
    ["chave errada", "Bearer chave-errada", 401],
    ["chave do serviço sem o prefixo Bearer", CHAVE_DO_SERVICO, 401],
    ["chave pública (anon) da plataforma", "Bearer eyJ.anon.publica", 401],
    ["cliente final logado", "Bearer sessao.cliente.aal2", 403],
    ["dona de loja", "Bearer sessao.owner.aal2", 403],
    ["gerente ou recepção de loja", "Bearer sessao.manager.aal2", 403],
    ["admin de loja (papel global admin)", "Bearer sessao.admin.aal2", 403],
    ["super_admin sem o segundo fator", "Bearer sessao.super_admin.aal1", 403],
  ] as const)("%s: %i, e a rotina não roda", async (_, authorization, status) => {
    const res = await chamar(authorization);
    expect(res.status).toBe(status);
    expect(g.lote).not.toHaveBeenCalled();
  });
});

describe("prova de posse em lote: quem pode chamar", () => {
  it("o serviço (chave service_role): roda sem usuário em verified_by", async () => {
    const res = await chamar(`Bearer ${CHAVE_DO_SERVICO}`);
    expect(res.status).toBe(200);
    expect(g.lote).toHaveBeenCalledWith({ executadoPor: null, depois: null, limite: undefined });
  });

  it("a dona da plataforma (super_admin com aal2): roda e fica registrada", async () => {
    const res = await chamar("Bearer sessao.super_admin.aal2", {
      depois: "00000000-0000-4000-8000-000000000001",
      limite: 10,
    });
    expect(res.status).toBe(200);
    expect(g.lote).toHaveBeenCalledWith({
      executadoPor: USUARIO,
      depois: "00000000-0000-4000-8000-000000000001",
      limite: 10,
    });
    expect(await res.json()).toMatchObject({ ok: true });
  });

  it.each([
    ["JSON quebrado", "{"],
    ["limite fora da faixa", { limite: 26 }],
    ["cursor que não é uuid", { depois: "x" }],
    ["campo desconhecido", { tudo: true }],
  ])("corpo inválido (%s): 400 sem rodar", async (_, corpo) => {
    const res = await post({
      params: {},
      request: new Request("https://brizu.example.invalid/api/internal/whatsapp/prova-de-posse", {
        method: "POST",
        headers: { authorization: `Bearer ${CHAVE_DO_SERVICO}` },
        body: typeof corpo === "string" ? corpo : JSON.stringify(corpo),
      }),
    });
    expect(res.status).toBe(400);
    expect(g.lote).not.toHaveBeenCalled();
  });
});
