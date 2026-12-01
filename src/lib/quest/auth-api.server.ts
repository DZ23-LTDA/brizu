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
 * Reserva de idempotência: DONO estável e RELÓGIO DO BANCO (migração
 * 20261124001650).
 *
 * - A reserva é o INSERT na PK de idempotency_keys com `reserva_dono` (UUID
 *   aleatório desta requisição). Entre requisições simultâneas com a mesma
 *   chave, só uma insere e executa; as outras recebem a resposta gravada ou
 *   409 "em andamento" — nunca executam em paralelo. Antes, quem perdia o
 *   insert executava mesmo assim (duas sincronizações com o Google juntas).
 * - O dono RENOVA a reserva a cada IDEMPOTENCIA_RENOVACAO_MS enquanto executa
 *   (brizu_idempotencia_renovar, pelo dono — perder a resposta de uma renovação
 *   não faz o dono "sumir": a próxima acha o mesmo dono).
 * - Reserva sem renovação há mais que IDEMPOTENCIA_PRAZO_S (o processo morreu)
 *   pode ser RETOMADA por outra requisição, que vira o novo dono
 *   (brizu_idempotencia_retomar). O tempo vem do banco: relógio diferente entre
 *   servidores não importa.
 * - Só o dono atual grava a resposta ou solta a reserva.
 * Limite conhecido: se o banco recusar TODAS as escritas depois de a operação
 * acontecer (gravar a resposta e soltar a reserva), não há como registrar o
 * resultado; a repetição com a mesma chave executa de novo depois do prazo.
 */
export const IDEMPOTENCIA_PRAZO_S = 120;
export const IDEMPOTENCIA_RENOVACAO_MS = 30_000;
/** Prazo de cada renovação e da espera pela renovação em voo ao terminar. */
export const IDEMPOTENCIA_PRAZO_RENOVAR_MS = 10_000;
export const IDEMPOTENCIA_ESPERA_AO_PARAR_MS = 5_000;

/**
 * Situação de uma chave de idempotência para ESTA requisição:
 * - `replay`: já há resposta gravada — devolva-a sem executar;
 * - `em_andamento`: outra requisição com a mesma chave está executando agora;
 * - `dono`: esta requisição reservou a chave e deve executar (`dono` = reserva_dono).
 */
export type ReservaIdempotente =
  | { tipo: "replay"; key: string; status: number; body: unknown }
  | { tipo: "em_andamento"; key: string }
  | { tipo: "dono"; key: string; dono: string };

const conflitoDeChave = (e: { message?: string; code?: string } | null) =>
  !!e && (e.code === "23505" || /duplicate key|already exists|23505/i.test(e.message ?? ""));

const idempotenciaIndisponivel = () =>
  new ApiError(503, "IDEMPOTENCY_UNAVAILABLE", "Não deu para registrar a operação. Tente de novo.");

// As RPCs ainda não estão nos tipos gerados do banco.
type RpcSolta = (
  nome: string,
  args: Record<string, unknown>,
) => Promise<{ data: unknown; error: { message: string; code?: string } | null }>;
const rpc = (ctx: ApiAuthContext, nome: string, args: Record<string, unknown>) =>
  (ctx.admin.rpc as unknown as RpcSolta).call(ctx.admin, nome, args);

/**
 * Idempotência: para endpoints marcados como idempotentes, o header
 * Idempotency-Key é obrigatório. Reserva a chave (ver o bloco acima).
 */
export async function requireIdempotencyKey(
  ctx: ApiAuthContext,
  request: Request,
  scope: string,
): Promise<ReservaIdempotente> {
  const header = request.headers.get("idempotency-key")?.trim();
  if (!header || header.length > 200 || !/^[\w.:-]+$/.test(header)) {
    throw badRequest("idempotency_key_required");
  }
  const key = `${scope}:${header}`;
  const dono = crypto.randomUUID();
  const reserva = await ctx.admin
    .from("idempotency_keys")
    .insert({ key, scope, reserva_dono: dono })
    .select("key")
    .maybeSingle();
  if (!reserva.error) {
    if (reserva.data) return { tipo: "dono", key, dono };
    // inseriu mas não confirmou a linha (ACK vazio): falha fechada, e solta o
    // que porventura gravou (pelo dono: nunca a reserva de outra requisição)
    logger.error("[quest.auth-api] reserva de idempotência sem confirmação", null, { scope });
    await soltarReserva(ctx, key, dono);
    throw idempotenciaIndisponivel();
  }
  if (!conflitoDeChave(reserva.error)) {
    // sem reserva gravada não há garantia de execução única: falha fechada
    logger.error("[quest.auth-api] reserva de idempotência não gravada", reserva.error, { scope });
    throw idempotenciaIndisponivel();
  }
  const { data: existente, error } = await ctx.admin
    .from("idempotency_keys")
    .select("response_status, response_body")
    .eq("key", key)
    .maybeSingle();
  if (error) {
    logger.error("[quest.auth-api] chave de idempotência não lida", error, { scope });
    throw idempotenciaIndisponivel();
  }
  // apagada entre o insert e a leitura (a outra requisição soltou a reserva):
  // pede para repetir em vez de executar sem reserva
  if (!existente) return { tipo: "em_andamento", key };
  if (existente.response_status != null) {
    return {
      tipo: "replay",
      key,
      status: existente.response_status,
      body: existente.response_body,
    };
  }
  // sem resposta: o dono está vivo (renovando) ou morreu; quem decide é o banco
  const retomada = await rpc(ctx, "brizu_idempotencia_retomar", {
    _key: key,
    _novo_dono: dono,
    _prazo_segundos: IDEMPOTENCIA_PRAZO_S,
  });
  if (retomada.error) {
    logger.error("[quest.auth-api] reserva abandonada não retomada", retomada.error, { scope });
    throw idempotenciaIndisponivel();
  }
  return typeof retomada.data === "string" && retomada.data
    ? { tipo: "dono", key, dono }
    : { tipo: "em_andamento", key };
}

/**
 * Grava a resposta final (só o dono). `true` só se a linha foi gravada; `false`
 * em erro OU nenhuma linha (reserva retomada por outra ou ACK vazio).
 */
export async function storeIdempotentResponse(
  ctx: ApiAuthContext,
  key: string,
  dono: string,
  status: number,
  body: unknown,
): Promise<boolean> {
  const { data, error } = await ctx.admin
    .from("idempotency_keys")
    .update({ response_status: status, response_body: body as Json })
    .eq("key", key)
    .eq("reserva_dono", dono)
    .is("response_status", null)
    .select("key");
  if (error) {
    logger.error("[quest.auth-api] resposta idempotente não gravada", error, { key });
    return false;
  }
  if ((data ?? []).length !== 1) {
    logger.error(
      "[quest.auth-api] resposta idempotente sem reserva (retomada ou ACK vazio)",
      null,
      {
        key,
      },
    );
    return false;
  }
  return true;
}

/** Solta a reserva (só a do dono): a repetição com a mesma chave executa de novo. */
async function soltarReserva(ctx: ApiAuthContext, key: string, dono: string): Promise<boolean> {
  const { error } = await ctx.admin
    .from("idempotency_keys")
    .delete()
    .eq("key", key)
    .eq("reserva_dono", dono)
    .is("response_status", null);
  // sem soltar, a repetição fica "em andamento" até o prazo (sem renovação) passar
  if (error) logger.error("[quest.auth-api] reserva de idempotência não solta", error, { key });
  return !error;
}

/** Resolve com `valor` se `p` não terminar em `ms` (nunca rejeita). */
function comPrazo<T>(p: Promise<T>, ms: number, valor: T): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const prazo = new Promise<T>((r) => {
    timer = setTimeout(() => r(valor), ms);
  });
  return Promise.race([p.catch(() => valor), prazo]).finally(() => clearTimeout(timer));
}

/**
 * Renova a reserva enquanto `run` executa. Cada renovação tem prazo (um pedido
 * pendurado não segura a cadeia) e a cadeia nunca rejeita. `parar()` encerra a
 * renovação esperando no máximo IDEMPOTENCIA_ESPERA_AO_PARAR_MS pela renovação
 * em voo: a resposta HTTP nunca fica presa nela.
 */
function renovarEnquantoExecuta(ctx: ApiAuthContext, key: string, dono: string) {
  let emVoo: Promise<void> = Promise.resolve();
  let parado = false;
  const timer = setInterval(() => {
    emVoo = emVoo
      .then(async () => {
        if (parado) return;
        const falhou = { data: null, error: { message: "renovacao_sem_resposta" } };
        const r = await comPrazo(
          rpc(ctx, "brizu_idempotencia_renovar", { _key: key, _dono: dono }),
          IDEMPOTENCIA_PRAZO_RENOVAR_MS,
          falhou,
        );
        if (typeof r.data !== "string" || !r.data) {
          logger.error("[quest.auth-api] reserva de idempotência não renovada", r.error ?? null, {
            key,
          });
        }
      })
      .catch(() => undefined);
  }, IDEMPOTENCIA_RENOVACAO_MS);
  return async () => {
    parado = true;
    clearInterval(timer);
    await comPrazo(emVoo, IDEMPOTENCIA_ESPERA_AO_PARAR_MS, undefined);
  };
}

/**
 * Wrapper para endpoints idempotentes: exige Idempotency-Key, reserva a chave
 * (uma execução por vez), reproduz a resposta gravada em repetições e persiste
 * o resultado da primeira execução. Com a chave reservada por outra requisição
 * em andamento, responde 409 IDEMPOTENCY_IN_PROGRESS (repita em instantes).
 * Resposta marcada `transitoria` (ex.: "ainda em andamento"), exceção e falha
 * ao gravar a resposta NÃO deixam resposta gravada: a reserva é solta e a
 * repetição com a mesma chave executa de novo.
 */
export async function withIdempotency(
  ctx: ApiAuthContext,
  request: Request,
  scope: string,
  run: () => Promise<{ status: number; body: unknown; transitoria?: true }>,
): Promise<Response> {
  const idem = await requireIdempotencyKey(ctx, request, scope);
  if (idem.tipo === "replay") return Response.json(idem.body, { status: idem.status });
  if (idem.tipo === "em_andamento") {
    return Response.json(
      {
        ok: false,
        error: {
          code: "IDEMPOTENCY_IN_PROGRESS",
          message: "Esta operação já está em andamento. Tente de novo em instantes.",
        },
      },
      { status: 409, headers: { "Retry-After": "2" } },
    );
  }
  const parar = renovarEnquantoExecuta(ctx, idem.key, idem.dono);
  let result: { status: number; body: unknown; transitoria?: true };
  try {
    result = await run();
  } catch (e) {
    await parar();
    await soltarReserva(ctx, idem.key, idem.dono);
    throw e;
  }
  await parar();
  if (result.transitoria) {
    await soltarReserva(ctx, idem.key, idem.dono);
  } else {
    // a operação JÁ aconteceu: insiste em gravar a resposta (falha passageira do
    // banco) antes de desistir e soltar a reserva
    let gravou = await storeIdempotentResponse(
      ctx,
      idem.key,
      idem.dono,
      result.status,
      result.body,
    );
    if (!gravou) {
      gravou = await storeIdempotentResponse(ctx, idem.key, idem.dono, result.status, result.body);
    }
    if (!gravou && !(await soltarReserva(ctx, idem.key, idem.dono))) {
      await soltarReserva(ctx, idem.key, idem.dono);
    }
  }
  return Response.json(result.body, { status: result.status });
}
/** Resposta de sucesso padronizada { ok: true, data }. */
export function apiOk(data: unknown, init?: ResponseInit): Response {
  return Response.json({ ok: true, data }, init);
}
