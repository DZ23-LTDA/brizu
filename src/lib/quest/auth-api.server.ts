/**
 * Autenticação/autorização para as rotas HTTP de contrato (/api/**).
 *
 * Espelha o middleware `requireSupabaseAuth` das server functions, mas para
 * handlers de rota: valida o JWT Supabase do header Authorization, devolve um
 * client com RLS do usuário (nunca service_role para escrita de tenant) e o
 * admin (service_role) somente para operações confiáveis do servidor.
 */
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import type { Database, Json } from "@/integrations/supabase/types";
import { logger } from "@/lib/logger";

export type ApiAuthContext = {
  userId: string;
  claims: Record<string, unknown>;
  /** Client com o JWT do usuário — RLS aplicada. */
  supabase: SupabaseClient<Database>;
  /** Service role — uso restrito a operações server-side confiáveis. */
  admin: SupabaseClient<Database>;
};

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message?: string,
  ) {
    super(message ?? code);
  }
}

export const unauthorized = (detail?: string) => new ApiError(401, "UNAUTHORIZED", detail);
export const forbidden = (detail?: string) => new ApiError(403, "FORBIDDEN", detail);
export const notFound = (detail?: string) => new ApiError(404, "NOT_FOUND", detail);
export const notConfigured = (detail?: string) => new ApiError(503, "NOT_CONFIGURED", detail);
export const rateLimited = (detail?: string) => new ApiError(429, "RATE_LIMITED", detail);
export const badRequest = (detail?: string) => new ApiError(400, "INVALID_REQUEST", detail);
/** 402: o recurso existe, a pessoa tem permissão, mas o PLANO não cobre. */
export const paymentRequired = (detail?: string) => new ApiError(402, "PLAN_REQUIRED", detail);

export function apiError(status: number, code: string, message?: string): Response {
  return Response.json({ ok: false, error: { code, message: message ?? code } }, { status });
}

type ApiRouteContext = {
  request: Request;
  params: Record<string, string>;
};

/** Envolve um handler convertendo ApiError/erro genérico em resposta JSON padronizada. */
export function withApiError(handler: (ctx: ApiRouteContext) => Promise<Response>) {
  return async (ctx: ApiRouteContext): Promise<Response> => {
    try {
      return await handler(ctx);
    } catch (e) {
      if (e instanceof ApiError) return apiError(e.status, e.code, e.message);
      return apiError(500, "ERROR");
    }
  };
}

function createSupabaseFetch(supabaseKey: string): typeof fetch {
  return (input, init) => {
    const headers = new Headers(
      typeof Request !== "undefined" && input instanceof Request ? input.headers : undefined,
    );
    if (init?.headers) {
      new Headers(init.headers).forEach((value, key) => headers.set(key, value));
    }
    if (
      (supabaseKey.startsWith("sb_publishable_") || supabaseKey.startsWith("sb_secret_")) &&
      headers.get("Authorization") === `Bearer ${supabaseKey}`
    ) {
      headers.delete("Authorization");
    }
    headers.set("apikey", supabaseKey);
    return fetch(input, { ...init, headers });
  };
}

/** Valida o Bearer JWT e devolve o contexto autenticado. Lança ApiError 401. */
export async function requireApiAuth(request: Request): Promise<ApiAuthContext> {
  const SUPABASE_URL = process.env.SUPABASE_URL;
  const SUPABASE_PUBLISHABLE_KEY = process.env.SUPABASE_PUBLISHABLE_KEY;
  if (!SUPABASE_URL || !SUPABASE_PUBLISHABLE_KEY) throw notConfigured("supabase_env_missing");

  const authHeader = request.headers.get("authorization");
  if (!authHeader?.startsWith("Bearer ")) throw unauthorized("missing_bearer");
  const token = authHeader.slice(7).trim();
  if (!token || token.split(".").length !== 3) throw unauthorized("invalid_token");

  const supabase = createClient<Database>(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, {
    global: {
      fetch: createSupabaseFetch(SUPABASE_PUBLISHABLE_KEY),
      headers: { Authorization: `Bearer ${token}` },
    },
    auth: { storage: undefined, persistSession: false, autoRefreshToken: false },
  });

  const { data, error } = await supabase.auth.getClaims(token);
  // Auth fora do ar ou lento (rede, 5xx) não prova token inválido: 503, para o
  // cliente tentar de novo em vez de tratar a sessão como expirada.
  if (error && (error.name === "AuthRetryableFetchError" || (error.status ?? 0) >= 500)) {
    throw new ApiError(503, "AUTH_UNAVAILABLE", "auth_unavailable");
  }
  if (error || !data?.claims?.sub) throw unauthorized("invalid_token");

  return {
    userId: data.claims.sub as string,
    claims: data.claims as Record<string, unknown>,
    supabase,
    admin: supabaseAdmin,
  };
}

/** O usuário autenticado precisa ser membro da loja (RPC is_shop_member). */
export async function assertShopMember(ctx: ApiAuthContext, shopId: string): Promise<void> {
  if (!/^[0-9a-f-]{36}$/i.test(shopId)) throw badRequest("invalid_shop_id");
  const { data: isMember, error } = await ctx.supabase.rpc("is_shop_member", {
    _shop_id: shopId,
    _user_id: ctx.userId,
  });
  if (error) throw forbidden();
  if (!isMember) throw forbidden();
}

/** O usuário precisa ser o dono principal da loja. */
export async function assertShopOwner(ctx: ApiAuthContext, shopId: string): Promise<void> {
  if (!/^[0-9a-f-]{36}$/i.test(shopId)) throw badRequest("invalid_shop_id");
  const { data: isOwner, error } = await ctx.supabase.rpc("is_shop_primary_owner", {
    _shop_id: shopId,
    _user_id: ctx.userId,
  });
  if (error) throw forbidden();
  if (!isOwner) throw forbidden();
}

/*
 * assertEntitlement() foi REMOVIDA. Ela aplicava uma matriz de features por plano
 * que eu havia inventado a partir dos bullets da landing; o modelo comercial real
 * (produtos no Stripe: "1 Profissional", "2 a 5", "6 a 15", "+15") diferencia por
 * CAPACIDADE, não por recurso. Não reintroduzir sem decisão do proprietário.
 *
 * O que continua valendo, e é aplicado pela RLS (não por esta camada):
 *  - trial vencido/assinatura cancelada -> loja em modo de leitura (dz23_can_write);
 *  - capacidade contratada de profissionais (dz23_within_professional_limit).
 */

/**
 * O usuário precisa poder gerir o profissional: o próprio profissional
 * (professionals.user_id) ou membro da loja do profissional. Lança 403/404.
 */
export async function assertCanManageProfessional(
  ctx: ApiAuthContext,
  professionalId: string,
): Promise<{ id: string; shop_id: string; user_id: string | null }> {
  if (!/^[0-9a-f-]{36}$/i.test(professionalId)) throw badRequest("invalid_professional_id");
  const { data: professional } = await ctx.supabase
    .from("professionals")
    .select("id, shop_id, user_id")
    .eq("id", professionalId)
    .maybeSingle();
  if (!professional) throw forbidden();
  if (professional.user_id === ctx.userId) return professional;
  const { data: isMember } = await ctx.supabase.rpc("is_shop_member", {
    _shop_id: professional.shop_id,
    _user_id: ctx.userId,
  });
  if (!isMember) throw forbidden();
  return professional;
}

/**
 * Administrador da plataforma.
 *
 * `user_roles.admin` nao e um papel de plataforma: a migration quest243 o
 * concede globalmente a qualquer membro `admin` de uma loja para manter a
 * compatibilidade do painel. Recursos globais, especialmente o blog
 * institucional, precisam exigir `super_admin`, igual as policies RLS da
 * quest244. Filtrar o papel na consulta tambem evita `maybeSingle()` falhar
 * quando o usuario possui varios papeis globais.
 */
export async function assertPlatformAdmin(ctx: ApiAuthContext): Promise<void> {
  const { data: role } = await ctx.supabase
    .from("user_roles")
    .select("role")
    .eq("user_id", ctx.userId)
    .eq("role", "super_admin")
    .maybeSingle();
  if (role?.role !== "super_admin") throw forbidden();
}

/**
 * Idempotência: para endpoints marcados como idempotentes, o header
 * Idempotency-Key é obrigatório. Repetições dentro da janela devolvem a
 * resposta gravada na primeira execução (tabela idempotency_keys).
 */
export async function requireIdempotencyKey(
  ctx: ApiAuthContext,
  request: Request,
  scope: string,
): Promise<{ key: string; replay: { status: number; body: unknown } | null }> {
  const header = request.headers.get("idempotency-key")?.trim();
  if (!header || header.length > 200 || !/^[\w.:-]+$/.test(header)) {
    throw badRequest("idempotency_key_required");
  }
  const fullKey = `${scope}:${header}`;
  const { data: existing } = await ctx.admin
    .from("idempotency_keys")
    .select("response_status, response_body")
    .eq("key", fullKey)
    .maybeSingle();
  if (existing && existing.response_status != null) {
    return {
      key: fullKey,
      replay: { status: existing.response_status ?? 0, body: existing.response_body },
    };
  }
  // Conflito é esperado: outra requisição com a MESMA chave em andamento. É por
  // isso que este claim NÃO protege concorrência — quem chega depois lê
  // response_status NULL e executa em paralelo. A proteção real de concorrência
  // é a idempotência do PROVEDOR (idempotencyKey da Stripe, correlationID da
  // Woovi). Qualquer erro que não seja conflito precisa aparecer.
  const claim = await ctx.admin.from("idempotency_keys").insert({ key: fullKey, scope });
  if (claim.error && !/duplicate key|already exists|23505/i.test(claim.error.message)) {
    logger.error("[quest.auth-api] claim de idempotência não gravado", claim.error, { scope });
  }
  return { key: fullKey, replay: null };
}

/** Grava a resposta final da chave de idempotência. */
export async function storeIdempotentResponse(
  ctx: ApiAuthContext,
  key: string,
  status: number,
  body: unknown,
): Promise<void> {
  // Se esta gravação falhar, a repetição da MESMA chave não encontra resposta
  // guardada e executa a operação de novo. Não dá para abortar (a operação já
  // aconteceu), mas tem que ficar registrado.
  const { error } = await ctx.admin
    .from("idempotency_keys")
    .update({ response_status: status, response_body: body as Json })
    .eq("key", key);
  if (error) logger.error("[quest.auth-api] resposta idempotente não gravada", error, { key });
}

/**
 * Wrapper para endpoints idempotentes: exige Idempotency-Key, reproduz a
 * resposta gravada em repetições e persiste o resultado da primeira execução.
 * Resposta marcada `transitoria` (ex.: "ainda em andamento") NÃO é gravada:
 * a repetição com a mesma chave executa de novo e pode obter o resultado final.
 */
export async function withIdempotency(
  ctx: ApiAuthContext,
  request: Request,
  scope: string,
  run: () => Promise<{ status: number; body: unknown; transitoria?: true }>,
): Promise<Response> {
  const idem = await requireIdempotencyKey(ctx, request, scope);
  if (idem.replay) return Response.json(idem.replay.body, { status: idem.replay.status });
  const result = await run();
  if (!result.transitoria) await storeIdempotentResponse(ctx, idem.key, result.status, result.body);
  return Response.json(result.body, { status: result.status });
}

/** Resposta de sucesso padronizada { ok: true, data }. */
export function apiOk(data: unknown, init?: ResponseInit): Response {
  return Response.json({ ok: true, data }, init);
}
