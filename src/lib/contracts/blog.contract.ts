/**
 * Contrato de Blog (frontend Lovable x backend Quest).
 *
 * O frontend NÃO gera conteúdo por IA e NÃO agenda publicações.
 * Aqui existem: tipos compartilhados, a especificação dos endpoints exigidos e
 * os clientes HTTP que falam com as rotas reais do Quest. Onde o servidor ainda
 * não expõe uma rota, o cliente devolve `BACKEND_NOT_IMPLEMENTED` — nunca um
 * sucesso simulado.
 */

import type { BackendEndpointSpec, BackendError, BackendResult } from "./backend-contract";

/* ------------------------------------------------------------------ */
/* Multivertical                                                       */
/* ------------------------------------------------------------------ */

/** Marca proprietária do conteúdo. Blog NUNCA é hardcoded como Barber. */
export const BLOG_BRANDS = ["DZ23_BARBER", "DZ23_BEAUTY"] as const;
export type BlogBrand = (typeof BLOG_BRANDS)[number];
/** Marca dos posts públicos do Brizu (valor gravado no banco; não é texto de tela). */
export const PUBLIC_BLOG_BRAND: BlogBrand = "DZ23_BARBER";

/** Nicho/vertical do conteúdo dentro da marca. */
export type BlogVertical = "BARBERSHOP" | "BEAUTY" | "GENERAL";

export const BLOG_BRAND_LABEL: Record<BlogBrand, string> = {
  DZ23_BARBER: "Brizu",
  DZ23_BEAUTY: "DZ23 Beleza",
};

export const BLOG_VERTICAL_LABEL: Record<BlogVertical, string> = {
  BARBERSHOP: "Barbearia",
  BEAUTY: "Beleza",
  GENERAL: "Geral",
};

/** Origem do conteúdo. Visível apenas no admin. */
export type BlogContentOrigin = "AI_GENERATED" | "EDITORIAL";

export const BLOG_ORIGIN_LABEL: Record<BlogContentOrigin, string> = {
  AI_GENERATED: "Gerado por IA",
  EDITORIAL: "Editorial",
};

/** Estados de ciclo de vida usados pelo painel administrativo. */
export type BlogPostStatus = "published" | "draft" | "scheduled" | "failed" | "archived";

export const BLOG_STATUS_LABEL: Record<BlogPostStatus, string> = {
  published: "Publicado",
  draft: "Rascunho",
  scheduled: "Agendado",
  failed: "Falhou",
  archived: "Arquivado",
};

/* ------------------------------------------------------------------ */
/* Modelos                                                             */
/* ------------------------------------------------------------------ */

export interface BlogCategoryRef {
  slug: string;
  name: string;
}

/** Shape mínimo consumido pelo card público (reutilizável entre verticais). */
export interface BlogCardPost {
  id: string;
  slug: string;
  title: string;
  excerpt: string | null;
  /** URL da capa; o card aplica fallback quando ausente/quebrada. */
  cover_image: string | null;
  category: BlogCategoryRef | null;
  published_at: string | null;
  reading_time_minutes: number | null;
  author: string | null;
  brand?: BlogBrand;
  vertical?: BlogVertical;
}

/** Item listado no painel administrativo. */
export interface BlogAdminPost {
  id: string;
  slug: string;
  title: string;
  excerpt: string | null;
  status: BlogPostStatus;
  category: string | null;
  brand: BlogBrand;
  vertical: BlogVertical;
  origin: BlogContentOrigin;
  published_at: string | null;
  scheduled_for: string | null;
  updated_at: string;
  failure_reason: string | null;
  views_count: number;
}

/** Estado da automação diária de geração (executada pelo Quest). */
export interface BlogGenerationStatus {
  enabled: boolean;
  /** Cron declarado no backend, apenas informativo. */
  schedule: string | null;
  last_run_at: string | null;
  last_run_status: "SUCCESS" | "FAILED" | "SKIPPED" | null;
  last_error: string | null;
  next_run_at: string | null;
  generated_today: number;
}

/* ------------------------------------------------------------------ */
/* Normalizadores (tolerantes a backend antigo)                        */
/* ------------------------------------------------------------------ */

export function normalizeBlogStatus(value: string | null | undefined): BlogPostStatus {
  switch (value) {
    case "published":
    case "draft":
    case "scheduled":
    case "failed":
    case "archived":
      return value;
    default:
      return "draft";
  }
}

export function normalizeBlogOrigin(value: string | null | undefined): BlogContentOrigin {
  return value === "AI_GENERATED" || value === "ai" ? "AI_GENERATED" : "EDITORIAL";
}

export function normalizeBlogBrand(value: string | null | undefined): BlogBrand {
  return value === "DZ23_BEAUTY" ? "DZ23_BEAUTY" : "DZ23_BARBER";
}

export function normalizeBlogVertical(value: string | null | undefined): BlogVertical {
  if (value === "BEAUTY" || value === "GENERAL") return value;
  return "BARBERSHOP";
}

/* ------------------------------------------------------------------ */
/* Endpoints exigidos do Quest                                         */
/* ------------------------------------------------------------------ */

export const BLOG_ENDPOINTS: BackendEndpointSpec[] = [
  {
    domain: "BLOG",
    method: "GET",
    pathProposed: "/api/public/blog",
    authRequired: false,
    requestType: "{ category?: string; brand?: BlogBrand; vertical?: BlogVertical; page?: number }",
    responseType: "{ items: BlogCardPost[]; total: number }",
    errorStates: ["ERROR", "RATE_LIMITED"],
    idempotencyRequired: false,
    notes: "Somente posts publicados. Nunca expor origem do conteúdo (AI_GENERATED) ao visitante.",
  },
  {
    domain: "BLOG",
    method: "GET",
    pathProposed: "/api/public/blog/:slug",
    authRequired: false,
    requestType: "{ slug: string }",
    responseType: "BlogArticle (conteúdo + SEO + relacionados)",
    errorStates: ["ERROR"],
    idempotencyRequired: false,
    notes: "Retornar seo_title, meta_description, canonical_url, og_* e twitter_*.",
  },
  {
    domain: "BLOG",
    method: "GET",
    pathProposed: "/api/admin/blog",
    authRequired: true,
    requestType: "{ status?: BlogPostStatus; brand?: BlogBrand; vertical?: BlogVertical }",
    responseType: "{ items: BlogAdminPost[] }",
    errorStates: ["UNAUTHORIZED", "FORBIDDEN", "ERROR"],
    idempotencyRequired: false,
  },
  {
    domain: "BLOG",
    method: "GET",
    pathProposed: "/api/admin/blog/:id",
    authRequired: true,
    requestType: "{ id: string }",
    responseType: "BlogAdminPost & { content_md: string }",
    errorStates: ["UNAUTHORIZED", "FORBIDDEN", "ERROR"],
    idempotencyRequired: false,
  },
  {
    domain: "BLOG",
    method: "PATCH",
    pathProposed: "/api/admin/blog/:id",
    authRequired: true,
    requestType: "Partial<BlogAdminPost & { content_md: string }>",
    responseType: "BlogAdminPost",
    errorStates: ["UNAUTHORIZED", "FORBIDDEN", "ERROR"],
    idempotencyRequired: false,
  },
  {
    domain: "BLOG",
    method: "POST",
    pathProposed: "/api/admin/blog/:id/publish",
    authRequired: true,
    requestType: "{ id: string; publish_at?: string }",
    responseType: "BlogAdminPost",
    errorStates: ["UNAUTHORIZED", "FORBIDDEN", "ERROR"],
    idempotencyRequired: true,
  },
  {
    domain: "BLOG",
    method: "POST",
    pathProposed: "/api/admin/blog/:id/unpublish",
    authRequired: true,
    requestType: "{ id: string }",
    responseType: "BlogAdminPost",
    errorStates: ["UNAUTHORIZED", "FORBIDDEN", "ERROR"],
    idempotencyRequired: true,
  },
  {
    domain: "BLOG",
    method: "DELETE",
    pathProposed: "/api/admin/blog/:id",
    authRequired: true,
    requestType: "{ id: string }",
    responseType: "{ deleted: true }",
    errorStates: ["UNAUTHORIZED", "FORBIDDEN", "ERROR"],
    idempotencyRequired: true,
    notes: "Exclusão exige confirmação explícita na UI.",
  },
  {
    domain: "BLOG",
    method: "GET",
    pathProposed: "/api/admin/blog/generation/status",
    authRequired: true,
    requestType: "void",
    responseType: "BlogGenerationStatus",
    errorStates: ["UNAUTHORIZED", "FORBIDDEN", "NOT_CONFIGURED", "ERROR"],
    idempotencyRequired: false,
    notes: "Scheduler e geração por IA são responsabilidade exclusiva do backend (Quest).",
  },
  {
    domain: "BLOG",
    method: "POST",
    pathProposed: "/api/admin/blog/generation/run",
    authRequired: true,
    requestType: "{ vertical?: BlogVertical; brand?: BlogBrand }",
    responseType: "{ queued: true; run_id: string }",
    errorStates: ["UNAUTHORIZED", "FORBIDDEN", "RATE_LIMITED", "NOT_CONFIGURED", "ERROR"],
    idempotencyRequired: true,
    notes: "Disparo manual da automação. O frontend apenas enfileira e exibe o status.",
  },
];

/* ------------------------------------------------------------------ */
/* Clientes HTTP                                                       */
/* ------------------------------------------------------------------ */

/** Envelope de resposta das rotas /api/** (ver `@/lib/quest/auth-api.server`). */
type ApiEnvelope<T> =
  | { ok: true; data: T }
  | { ok: false; error?: { code?: string; message?: string } };

/** Códigos de erro que a UI já sabe renderizar; o resto vira "ERROR". */
function toBackendErrorCode(code: string | undefined): BackendError["code"] {
  switch (code) {
    case "UNAUTHORIZED":
    case "FORBIDDEN":
    case "RATE_LIMITED":
    case "NOT_CONFIGURED":
      return code;
    default:
      return "ERROR";
  }
}

const ERROR_MESSAGE: Record<string, string> = {
  UNAUTHORIZED: "Sessão expirada. Entre novamente para ver a automação de conteúdo.",
  FORBIDDEN: "Sua conta não tem permissão para gerenciar a automação de conteúdo.",
  RATE_LIMITED: "Muitas execuções seguidas. Aguarde alguns minutos antes de tentar de novo.",
  NOT_CONFIGURED: "A automação de conteúdo ainda não está configurada no servidor.",
  ERROR: "Não foi possível falar com o servidor de automação de conteúdo.",
};

function backendError(code: string | undefined, detail?: string): BackendError {
  const mapped = toBackendErrorCode(code);
  return {
    ok: false,
    code: mapped,
    // O detalhe cru do servidor (ex.: "stripe_env_missing") é técnico demais para
    // a tela; entra só como complemento da mensagem em pt-BR.
    message: detail ? `${ERROR_MESSAGE[mapped]} (${detail})` : ERROR_MESSAGE[mapped],
  };
}

/**
 * Token do usuário logado. O getter do client Supabase LANÇA quando as env vars
 * faltam (SSR, testes, ambiente mal configurado) — e um contrato que promete
 * `BackendResult` não pode lançar. Import dinâmico + try/catch: quem importa só
 * os TIPOS daqui não arrasta o client do browser junto.
 */
async function getAccessToken(): Promise<
  { ok: true; token: string } | { ok: false; code: "UNAUTHORIZED" | "NOT_CONFIGURED" }
> {
  try {
    const { supabase } = await import("@/integrations/supabase/client");
    const { data } = await supabase.auth.getSession();
    const token = data.session?.access_token;
    return token ? { ok: true, token } : { ok: false, code: "UNAUTHORIZED" };
  } catch {
    return { ok: false, code: "NOT_CONFIGURED" };
  }
}

/**
 * Chamada autenticada às rotas /api/**. O JWT do Supabase vai no header
 * Authorization porque `requireApiAuth` valida o Bearer — cookie não serve.
 */
async function callApi<T>(
  path: string,
  init: { method: "GET" | "POST"; body?: unknown; idempotencyKey?: string },
): Promise<BackendResult<T>> {
  const auth = await getAccessToken();
  if (!auth.ok) {
    return backendError(
      auth.code,
      auth.code === "NOT_CONFIGURED" ? "configuração do Supabase ausente" : undefined,
    );
  }
  const token = auth.token;

  const headers: Record<string, string> = { Authorization: `Bearer ${token}` };
  if (init.body !== undefined) headers["Content-Type"] = "application/json";
  if (init.idempotencyKey) headers["Idempotency-Key"] = init.idempotencyKey;

  let res: Response;
  try {
    res = await fetch(path, {
      method: init.method,
      headers,
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
    });
  } catch {
    return backendError("ERROR", "rede indisponível");
  }

  const json = (await res.json().catch(() => null)) as ApiEnvelope<T> | null;
  if (!json) return backendError("ERROR", `HTTP ${res.status}`);
  if (!res.ok || json.ok !== true) {
    const err = json.ok === false ? json.error : undefined;
    return backendError(err?.code ?? String(res.status), err?.message);
  }
  return { ok: true, data: json.data };
}

/** GET /api/admin/blog/generation/status */
export async function getBlogGenerationStatus(): Promise<BackendResult<BlogGenerationStatus>> {
  return callApi<BlogGenerationStatus>("/api/admin/blog/generation/status", { method: "GET" });
}

/**
 * POST /api/admin/blog/generation/run — a rota exige Idempotency-Key, então o
 * cliente gera uma por disparo; um retry do mesmo clique reaproveita a chave e
 * o servidor devolve a resposta já gravada em vez de enfileirar duas vezes.
 */
export async function runBlogGeneration(
  params: { vertical?: BlogVertical; brand?: BlogBrand } = {},
  idempotencyKey?: string,
): Promise<BackendResult<{ queued: boolean; run_id: string; status?: string; skipped?: string }>> {
  return callApi("/api/admin/blog/generation/run", {
    method: "POST",
    body: params,
    idempotencyKey: idempotencyKey ?? newIdempotencyKey(),
  });
}

/** UUID v4 quando disponível; fallback para ambientes sem WebCrypto. */
function newIdempotencyKey(): string {
  const c = globalThis.crypto;
  if (c && typeof c.randomUUID === "function") return c.randomUUID();
  return `blog-gen-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}
