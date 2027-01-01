/**
 * Autenticação/autorização para as rotas HTTP de contrato (/api/**).
 *
 * Espelha o middleware `requireSupabaseAuth` das server functions, mas para
 * handlers de rota: valida o JWT Supabase do header Authorization, devolve um
 * client com RLS do usuário (nunca service_role para escrita de tenant) e o
 * admin (service_role) somente para operações confiáveis do servidor.
 */
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { lerAmbiente } from "@/lib/config/ambiente.server";
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import type { Database, Json } from "@/integrations/supabase/types";
import { logger } from "@/lib/infra/logger";
import { CONFIRMACAO_NECESSARIA } from "@/lib/conta/pedir-confirmacao";
import { estadoDaSessao, SUPORTE_NAO_PODE } from "@/lib/conta/sessao-viva";
import { podeConectarGoogleDoProfissional } from "@/lib/google/quem-conecta-google.server";

type ApiAuthContext = {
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
export const badRequest = (detail?: string) => new ApiError(400, "INVALID_REQUEST", detail);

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
  const SUPABASE_URL = lerAmbiente("SUPABASE_URL");
  const SUPABASE_PUBLISHABLE_KEY = lerAmbiente("SUPABASE_PUBLISHABLE_KEY");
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
  const sessao = await estadoDaSessao(supabase, data.claims);
  if (sessao === "indisponivel") {
    throw new ApiError(503, "AUTH_UNAVAILABLE", "auth_unavailable");
  }
  if (sessao === "encerrada") throw unauthorized("invalid_token");
  if (sessao === "falta_fator") throw unauthorized("second_factor_required");
  // nenhuma rota atende a sessão aberta pelo suporte na conta de outra pessoa (item 1.165)
  if (sessao === "suporte") throw forbidden(SUPORTE_NAO_PODE);

  return {
    userId: data.claims.sub as string,
    claims: data.claims as Record<string, unknown>,
    supabase,
    admin: supabaseAdmin,
  };
}

/** Ação sensível: a pessoa entrou há até 15 minutos. O navegador reconhece o código e pede para entrar de novo. */
export async function assertConfirmacao(ctx: ApiAuthContext): Promise<void> {
  const { data, error } = await ctx.supabase.rpc("brizu_confirmacao_recente");
  if (error) throw new ApiError(503, "AUTH_UNAVAILABLE", "auth_unavailable");
  if (data !== true) throw new ApiError(403, "CONFIRMACAO_NECESSARIA", CONFIRMACAO_NECESSARIA);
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

/** Quem devolve dinheiro ao cliente: a dona ou a sócia (brizu_dona_da_loja). O resto do dinheiro segue assertShopOwner. */
export async function assertDonaDaLoja(ctx: ApiAuthContext, shopId: string): Promise<void> {
  if (!/^[0-9a-f-]{36}$/i.test(shopId)) throw badRequest("invalid_shop_id");
  const { data: ehDona, error } = await ctx.supabase.rpc("brizu_dona_da_loja", {
    _shop_id: shopId,
    _user_id: ctx.userId,
  });
  if (error || ehDona !== true) throw forbidden();
}

/*
 * assertEntitlement() foi REMOVIDA. Ela aplicava uma matriz de features por plano
 * que eu havia inventado a partir dos bullets da landing; o modelo comercial real
 * (produtos no Stripe: "1 Profissional", "2 a 5", "6 a 15", "+15") diferencia por
 * CAPACIDADE, não por recurso. Não reintroduzir sem decisão do proprietário.
 *
 * O que continua valendo, e é aplicado pelo banco (não por esta camada):
 *  - trial vencido/assinatura cancelada -> loja em modo de leitura (dz23_can_write);
 *  - capacidade contratada de profissionais (gatilhos teto_de_profissionais_*).
 */

/**
 * O usuário precisa poder conectar e gerir o Google Agenda do profissional: o
 * próprio profissional ou o dono/admin da loja dele. A regra está em
 * podeConectarGoogleDoProfissional (src/lib/google/quem-conecta-google.server.ts),
 * a mesma das funções do servidor e dos retornos do Google. Lança 400/403;
 * erro de banco também nega.
 */
export async function assertPodeConectarGoogleDoProfissional(
  ctx: ApiAuthContext,
  professionalId: string,
): Promise<{ id: string; shop_id: string; user_id: string | null }> {
  if (!/^[0-9a-f-]{36}$/i.test(professionalId)) throw badRequest("invalid_professional_id");
  const decisao = await podeConectarGoogleDoProfissional(ctx.supabase, ctx.userId, professionalId);
  if (!decisao.ok) {
    if (decisao.motivo === "erro") {
      logger.warn("[gcal] autorização da agenda falhou no banco", {
        extra: { codigo: decisao.codigo },
      });
    }
    throw forbidden();
  }
  return decisao.profissional;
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
  // REQ-TOTP-05: o papel só vale com o segundo fator (aal2), como no banco
  if (ctx.claims?.aal !== "aal2") throw forbidden("mfa_required");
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
const IDEMPOTENCIA_PRAZO_RENOVAR_MS = 10_000;
export const IDEMPOTENCIA_ESPERA_AO_PARAR_MS = 5_000;

/**
 * Situação de uma chave de idempotência para ESTA requisição:
 * - `replay`: já há resposta gravada — devolva-a sem executar;
 * - `em_andamento`: outra requisição com a mesma chave está executando agora;
 * - `dono`: esta requisição reservou a chave e deve executar (`dono` = reserva_dono).
 */
type ReservaIdempotente =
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
 * Impressão digital do pedido (SHA-256 de método, caminho e corpo bruto): a
 * mesma Idempotency-Key reaproveitada com OUTRO pedido é recusada em vez de
 * devolver a resposta do primeiro. O corpo é lido de um clone; a rota que
 * precisa do corpo lê de request.clone() também. Corpo original já consumido é
 * erro de programação: falha alto (nunca uma impressão mais fraca em silêncio).
 */
async function impressaoDoPedido(request: Request): Promise<string> {
  if (request.bodyUsed) {
    // erro de programação da rota: nunca uma impressão sem o corpo
    logger.error("[quest.auth-api] corpo lido do pedido original antes do withIdempotency", null);
    throw new ApiError(500, "IDEMPOTENCY_BODY_CONSUMED", "Erro interno ao registrar a operação.");
  }
  const grandeDemais = () => new ApiError(413, "PAYLOAD_TOO_LARGE", "Pedido grande demais.");
  // tamanho declarado: recusa antes de ler
  const declarado = Number(request.headers.get("content-length") ?? "");
  if (Number.isFinite(declarado) && declarado > IDEMPOTENCIA_CORPO_MAX) throw grandeDemais();
  // corpo BRUTO em bytes (não texto: bytes inválidos não viram o mesmo caractere)
  const corpo = new Uint8Array(await request.clone().arrayBuffer());
  if (corpo.byteLength > IDEMPOTENCIA_CORPO_MAX) throw grandeDemais();
  const url = new URL(request.url);
  const cabeca = new TextEncoder().encode(`${request.method}\n${url.pathname}${url.search}\n`);
  const bytes = new Uint8Array(cabeca.byteLength + corpo.byteLength);
  bytes.set(cabeca);
  bytes.set(corpo, cabeca.byteLength);
  const hash = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(hash), (b) => b.toString(16).padStart(2, "0")).join("");
}

/** Corpo máximo de uma operação idempotente (as rotas mandam JSON pequeno). */
const IDEMPOTENCIA_CORPO_MAX = 1_000_000;

const chaveReaproveitada = () =>
  new ApiError(
    422,
    "IDEMPOTENCY_KEY_REUSED",
    "Esta chave de idempotência já foi usada com outro pedido. Use uma chave nova.",
  );

/**
 * Idempotência: para endpoints marcados como idempotentes, o header
 * Idempotency-Key é obrigatório. Reserva a chave (ver o bloco acima). A chave é
 * POR USUÁRIO (outra conta com a mesma Idempotency-Key nunca recebe a resposta
 * desta) e guarda a impressão digital do pedido (migração 20261124001740).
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
  const key = `${scope}:${ctx.userId}:${header}`;
  const impressao = await impressaoDoPedido(request);
  // Transição: reservas gravadas antes da 20261124001740 têm a chave SEM o
  // usuário. Enquanto valerem (expires_at), a mesma chave é recusada: sem saber
  // de quem era, nunca devolve aquela resposta (seria de outra conta) e nunca
  // executa de novo (o primeiro pedido pode ter acontecido).
  const legada = await ctx.admin
    .from("idempotency_keys")
    .select("response_status, created_at")
    .eq("key", `${scope}:${header}`)
    .gt("expires_at", new Date().toISOString())
    .maybeSingle();
  if (legada.error) {
    logger.error("[quest.auth-api] chave de idempotência antiga não lida", legada.error, { scope });
    throw idempotenciaIndisponivel();
  }
  if (legada.data) {
    if (legada.data.response_status != null) {
      // não dá para saber se foi esta conta nem devolver a resposta: o cliente
      // tem de CONFERIR se a operação já aconteceu antes de repetir com outra
      // chave (nunca "use outra chave" às cegas: repetiria um reembolso)
      throw new ApiError(
        409,
        "IDEMPOTENCY_LEGACY_KEY",
        "Esta chave foi usada antes de uma atualização do sistema. Confira se a operação já aconteceu antes de repetir com outra chave.",
      );
    }
    // reserva antiga sem resposta: em andamento até o prazo sem renovação; depois
    // dele o código antigo também a retomaria, então segue com a chave nova
    const idade = Date.now() - new Date(String(legada.data.created_at)).getTime();
    if (!(idade > IDEMPOTENCIA_PRAZO_S * 1000)) return { tipo: "em_andamento", key };
  }
  const dono = crypto.randomUUID();
  const reserva = await ctx.admin
    .from("idempotency_keys")
    .insert({ key, scope, reserva_dono: dono, request_hash: impressao })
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
    .select("response_status, response_body, request_hash")
    .eq("key", key)
    .maybeSingle();
  if (error) {
    logger.error("[quest.auth-api] chave de idempotência não lida", error, { scope });
    throw idempotenciaIndisponivel();
  }
  // apagada entre o insert e a leitura (a outra requisição soltou a reserva):
  // pede para repetir em vez de executar sem reserva
  if (!existente) return { tipo: "em_andamento", key };
  // mesma chave, OUTRO pedido: nem devolve a resposta do primeiro, nem executa
  // (linhas antigas sem impressão são aceitas como antes)
  if (existente.request_hash != null && existente.request_hash !== impressao) {
    throw chaveReaproveitada();
  }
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
