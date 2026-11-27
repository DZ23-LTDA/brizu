/**
 * Quest — Blog server-side (§18–§25).
 *
 * - Multivertical: brand DZ23_BARBER|DZ23_BEAUTY com conteúdo separado.
 * - Público nunca vê origem (AI_GENERATED) nem nada além de published.
 * - Qualidade: quality gate obrigatório antes de publicar (§22); imagem de
 *   capa sem provider = post DRAFT + flag BLOG_IMAGE_PROVIDER_REQUIRED (§23).
 * - Geração 100% server-side via AI Router (§26 — Ollama intocado).
 */
import { DEFAULT_TZ } from "@/lib/datetime";
import { logger } from "@/lib/logger";
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { supabase } from "@/integrations/supabase/client";
import type { Database } from "@/integrations/supabase/types";
import type {
  BlogAdminPost,
  BlogBrand,
  BlogCardPost,
  BlogContentOrigin,
  BlogGenerationStatus,
  BlogPostStatus,
  BlogVertical,
} from "@/lib/contracts/blog.contract";
import { PUBLIC_BLOG_BRAND } from "@/lib/contracts/blog.contract";

const PAGE_SIZE = 12;

interface PublicBlogRow {
  id: string;
  title: string;
  slug: string;
  excerpt: string | null;
  content_md: string;
  cover_url: string | null;
  cover_alt: string | null;
  author_name: string | null;
  published_at: string | null;
  updated_at: string;
  seo_title: string | null;
  seo_description: string | null;
  og_image_url: string | null;
  reading_minutes: number | null;
  category_id: string | null;
  category: { slug: string; name: string } | null;
}

function toPublicCard(row: PublicBlogRow): BlogCardPost {
  return {
    id: row.id,
    slug: row.slug,
    title: row.title,
    excerpt: row.excerpt,
    cover_image: row.cover_url,
    category: row.category,
    published_at: row.published_at,
    reading_time_minutes: row.reading_minutes,
    author: row.author_name,
    brand: PUBLIC_BLOG_BRAND,
    vertical: "BARBERSHOP",
  };
}

interface BlogRow {
  id: string;
  title: string;
  slug: string;
  excerpt: string | null;
  content_md: string;
  cover_url: string | null;
  category_id: string | null;
  author_name: string | null;
  status: string;
  published_at: string | null;
  seo_title: string | null;
  seo_description: string | null;
  og_image_url: string | null;
  reading_minutes: number | null;
  views_count: number;
  updated_at: string;
  content_origin: string | null;
  brand: string;
  vertical: string;
  scheduled_for: string | null;
  failure_reason: string | null;
  canonical_url: string | null;
  cover_alt: string | null;
  categories?: { slug: string; name: string } | null;
}

function toCard(row: BlogRow): BlogCardPost {
  return {
    id: row.id,
    slug: row.slug,
    title: row.title,
    excerpt: row.excerpt,
    cover_image: row.cover_url,
    category: row.categories ? { slug: row.categories.slug, name: row.categories.name } : null,
    published_at: row.published_at,
    reading_time_minutes: row.reading_minutes,
    author: row.author_name,
    brand: row.brand as BlogBrand,
    vertical: row.vertical as BlogVertical,
  };
}

function toAdmin(row: BlogRow): BlogAdminPost {
  return {
    id: row.id,
    slug: row.slug,
    title: row.title,
    excerpt: row.excerpt,
    status: row.status as BlogPostStatus,
    category: row.categories?.slug ?? null,
    brand: row.brand as BlogBrand,
    vertical: row.vertical as BlogVertical,
    origin: (row.content_origin ?? "EDITORIAL") as BlogContentOrigin,
    published_at: row.published_at,
    scheduled_for: row.scheduled_for,
    updated_at: row.updated_at,
    failure_reason: row.failure_reason,
    views_count: row.views_count,
  };
}

const BLOG_SELECT = `
  id, title, slug, excerpt, content_md, cover_url, category_id, author_name,
  status, published_at, seo_title, seo_description, og_image_url,
  reading_minutes, views_count, updated_at, content_origin, brand, vertical,
  scheduled_for, failure_reason, canonical_url, cover_alt,
  categories:blog_categories(slug, name)
`;

/* ------------------------------- público -------------------------------- */

export async function listPublicPosts(filters: {
  category?: string;
  brand?: string;
  vertical?: string;
  page?: number;
}): Promise<{ items: BlogCardPost[]; total: number }> {
  if (
    (filters.brand && filters.brand !== PUBLIC_BLOG_BRAND) ||
    (filters.vertical && filters.vertical !== "BARBERSHOP")
  ) {
    return { items: [], total: 0 };
  }
  const page = Math.max(1, filters.page ?? 1);
  let query = supabase
    .from("blog_public_posts" as never)
    .select(
      "id, title, slug, excerpt, cover_url, author_name, published_at, reading_minutes, category",
      { count: "exact" },
    )
    .eq("brand", PUBLIC_BLOG_BRAND)
    .order("published_at", { ascending: false })
    .range((page - 1) * PAGE_SIZE, page * PAGE_SIZE - 1);
  if (filters.category) {
    const { data: cat, error: categoryError } = await supabase
      .from("blog_public_categories" as never)
      .select("id")
      .eq("brand", PUBLIC_BLOG_BRAND)
      .eq("slug", filters.category)
      .maybeSingle();
    if (categoryError) throw categoryError;
    if (!cat) return { items: [], total: 0 };
    query = query.eq("category_id", (cat as { id: string }).id);
  }
  const { data, count, error } = await query;
  if (error) throw error;
  return {
    items: ((data ?? []) as PublicBlogRow[]).map(toPublicCard),
    total: count ?? 0,
  };
}

export async function getPublicPost(slug: string): Promise<{
  post: BlogCardPost & {
    content_md: string;
    seo_title: string | null;
    meta_description: string | null;
    canonical_url: string | null;
    og_image_url: string | null;
    cover_alt: string | null;
    updated_at: string;
  };
  related: BlogCardPost[];
} | null> {
  const { data, error } = await supabase
    .from("blog_public_posts" as never)
    .select(
      "id, title, slug, excerpt, content_md, cover_url, cover_alt, author_name, published_at, updated_at, seo_title, seo_description, og_image_url, reading_minutes, category_id, category",
    )
    .eq("slug", slug)
    .eq("brand", PUBLIC_BLOG_BRAND)
    .maybeSingle();
  if (error) throw error;
  if (!data) return null;
  const row = data as PublicBlogRow;

  const { data: rel, error: relatedError } = await supabase
    .from("blog_public_posts" as never)
    .select(
      "id, title, slug, excerpt, cover_url, author_name, published_at, reading_minutes, category",
    )
    .eq("brand", PUBLIC_BLOG_BRAND)
    .neq("id", row.id)
    .order("published_at", { ascending: false })
    .limit(3);
  if (relatedError) throw relatedError;

  return {
    post: {
      ...toPublicCard(row),
      content_md: row.content_md,
      seo_title: row.seo_title,
      meta_description: row.seo_description,
      canonical_url: `https://brizu.com.br/blog/${row.slug}`,
      og_image_url: row.og_image_url,
      cover_alt: row.cover_alt,
      updated_at: row.updated_at,
    },
    related: ((rel ?? []) as PublicBlogRow[]).map(toPublicCard),
  };
}

/* -------------------------------- admin --------------------------------- */

export async function listAdminPosts(filters: {
  status?: string;
  brand?: string;
  vertical?: string;
}): Promise<{ items: BlogAdminPost[] }> {
  let query = supabaseAdmin
    .from("blog_posts")
    .select(BLOG_SELECT)
    .order("updated_at", { ascending: false })
    .limit(200);
  if (filters.status) query = query.eq("status", filters.status);
  if (filters.brand) query = query.eq("brand", filters.brand);
  if (filters.vertical) query = query.eq("vertical", filters.vertical);
  const { data } = await query;
  return { items: ((data ?? []) as BlogRow[]).map(toAdmin) };
}

export async function getAdminPost(id: string): Promise<
  | (BlogAdminPost & {
      content_md: string;
      cover_url: string | null;
      seo_title: string | null;
      seo_description: string | null;
    })
  | null
> {
  const { data } = await supabaseAdmin
    .from("blog_posts")
    .select(BLOG_SELECT)
    .eq("id", id)
    .maybeSingle();
  if (!data) return null;
  const row = data as BlogRow;
  return {
    ...toAdmin(row),
    content_md: row.content_md,
    cover_url: row.cover_url,
    seo_title: row.seo_title,
    seo_description: row.seo_description,
  };
}

export async function updateAdminPost(
  id: string,
  patch: Partial<{
    title: string;
    slug: string;
    excerpt: string;
    content_md: string;
    cover_url: string | null;
    cover_alt: string | null;
    seo_title: string | null;
    seo_description: string | null;
    canonical_url: string | null;
    scheduled_for: string | null;
  }>,
): Promise<BlogAdminPost> {
  const clean: Database["public"]["Tables"]["blog_posts"]["Update"] = {
    updated_at: new Date().toISOString(),
  };
  for (const [key, value] of Object.entries(patch)) {
    if (value !== undefined) (clean as Record<string, unknown>)[key] = value;
  }
  await supabaseAdmin.from("blog_posts").update(clean).eq("id", id);
  const post = await getAdminPost(id);
  if (!post) throw new Error("POST_NOT_FOUND");
  return post;
}

export async function publishPost(id: string, publishAt?: string): Promise<BlogAdminPost> {
  const post = await getAdminPost(id);
  if (!post) throw new Error("POST_NOT_FOUND");
  const gate = await runQualityGate(id);
  if (!gate.passed) {
    await markFailed(id, `quality_gate:${gate.failures.join(";")}`);
    throw new Error("QUALITY_GATE_FAILED");
  }
  const when = publishAt ?? new Date().toISOString();
  const scheduled = new Date(when).getTime() > Date.now() + 60_000;
  await supabaseAdmin
    .from("blog_posts")
    .update({
      status: scheduled ? "scheduled" : "published",
      published_at: scheduled ? null : when,
      scheduled_for: scheduled ? when : null,
      updated_at: new Date().toISOString(),
    })
    .eq("id", id);
  const updated = await getAdminPost(id);
  return updated!;
}

export async function unpublishPost(id: string): Promise<BlogAdminPost> {
  await supabaseAdmin
    .from("blog_posts")
    .update({
      status: "draft",
      published_at: null,
      scheduled_for: null,
      updated_at: new Date().toISOString(),
    })
    .eq("id", id);
  const post = await getAdminPost(id);
  if (!post) throw new Error("POST_NOT_FOUND");
  return post;
}

export async function deletePost(id: string): Promise<{ deleted: true }> {
  await supabaseAdmin.from("blog_posts").delete().eq("id", id);
  return { deleted: true };
}

async function markFailed(id: string, reason: string): Promise<void> {
  await supabaseAdmin
    .from("blog_posts")
    .update({
      status: "failed",
      failure_reason: reason.slice(0, 500),
      updated_at: new Date().toISOString(),
    })
    .eq("id", id);
}

/* ----------------------------- quality gate ----------------------------- */

const PLACEHOLDER_PATTERNS = [
  /\blorem ipsum\b/i,
  /\bTODO\b/,
  /\[placeholder\]/i,
  /\{\{[a-z_]+\}\}/i,
  /\bexemplo de texto\b/i,
];

const UNSAFE_CLAIMS = [
  /\bcura\b/i,
  /\bmilagre\b/i,
  /\b100%\s+garantid/i,
  /\bresultado\s+garantido\b/i,
  /\bsem\s+efeitos?\s+colaterais?\b/i,
];

function normalizeText(t: string): string {
  return t
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9 ]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

function tokenOverlapRatio(a: string, b: string): number {
  const ta = new Set(
    normalizeText(a)
      .split(" ")
      .filter((w) => w.length > 3),
  );
  const tb = new Set(
    normalizeText(b)
      .split(" ")
      .filter((w) => w.length > 3),
  );
  if (ta.size === 0 || tb.size === 0) return 0;
  let common = 0;
  for (const w of ta) if (tb.has(w)) common += 1;
  return common / Math.min(ta.size, tb.size);
}

export interface QualityGateResult {
  passed: boolean;
  failures: string[];
}

/** §22: falhou = DRAFT/FAILED com failure_reason. */
export async function runQualityGate(postId: string): Promise<QualityGateResult> {
  const failures: string[] = [];
  const post = await getAdminPost(postId);
  if (!post) return { passed: false, failures: ["post_not_found"] };

  if (!post.title || post.title.trim().length < 10) failures.push("title_missing_or_short");
  if (!post.slug || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(post.slug)) failures.push("slug_invalid");
  if (!post.excerpt || post.excerpt.trim().length < 30) failures.push("excerpt_missing_or_short");
  if (!post.content_md || post.content_md.trim().length < 400) failures.push("body_too_short");
  if (!post.category) failures.push("category_missing");
  // §23: capa exige provider real; URL ausente mantém DRAFT — não inventar.
  const hasCover = Boolean(post.cover_url ?? null);
  if (!hasCover) failures.push("BLOG_IMAGE_PROVIDER_REQUIRED");

  const text = `${post.title} ${post.excerpt ?? ""} ${post.content_md}`;
  if (PLACEHOLDER_PATTERNS.some((p) => p.test(text))) failures.push("placeholder_detected");
  if (UNSAFE_CLAIMS.some((p) => p.test(text))) failures.push("unsafe_claim_detected");

  // SEO mínimo.
  if (!post.seo_title || post.seo_title.trim().length < 10) failures.push("seo_title_missing");
  if (!post.seo_description || post.seo_description.trim().length < 50) {
    failures.push("meta_description_missing");
  }

  // Similaridade com títulos já existentes (anti-duplicata).
  const { data: others } = await supabaseAdmin
    .from("blog_posts")
    .select("id, title")
    .eq("brand", post.brand)
    .neq("id", post.id)
    .limit(200);
  for (const other of (others ?? []) as Array<{ id: string; title: string }>) {
    if (tokenOverlapRatio(post.title, other.title) >= 0.8) {
      failures.push("duplicate_similar_title");
      break;
    }
  }

  return { passed: failures.length === 0, failures };
}

/* --------------------------- geração diária IA --------------------------- */

function slugify(text: string): string {
  return normalizeText(text).replace(/ /g, "-").slice(0, 80).replace(/-+$/, "");
}

interface GeneratedContent {
  title: string;
  slug?: string;
  excerpt: string;
  body_md: string;
  category_slug?: string;
  seo_title: string;
  meta_description: string;
}

/**
 * Temas permitidos para o radar de pautas: palavra-chave (sem acento, em
 * minúsculas) → rótulo que vai para a IA. Só estes rótulos saem do RSS.
 */
const TEMAS_DO_RADAR: ReadonlyArray<readonly [RegExp, string]> = [
  // Todo termo começa em início de palavra (\b): "desesmaltado" não vira "unhas".
  [/\b(?:unha|esmalt|manicure|nail)/, "unhas"],
  [/\b(?:cabel|fios?\b|corte|coloracao|mechas|loir)/, "cabelo"],
  [/\b(?:pele\b|skincare|skin care|acne|hidrata|protetor solar)/, "cuidados com a pele"],
  [/\b(?:maquiag|make\b|batom)/, "maquiagem"],
  [/\b(?:sobrancelh|cilio)/, "sobrancelhas e cílios"],
  [/\b(?:barba|barbear)/, "barba"],
  [/\b(?:massag|relaxa)/, "massagem"],
  [/\b(?:pilates|yoga|alongament)/, "pilates e yoga"],
  [/\b(?:treino|academia|fitness|exercicio)/, "treino"],
  [/\b(?:perfum|fragranc)/, "perfumes"],
  [/\b(?:tendenc|verao\b|inverno\b|outono\b|primavera)/, "tendências da estação"],
  [/\b(?:bem-estar|bem estar|sono\b|autocuidado)/, "bem-estar"],
  [/\b(?:depila|laser\b)/, "depilação"],
  [/\b(?:tatua|tattoo)/, "tatuagem"],
];

export function temasEmAlta(titulos: readonly string[]): string[] {
  const achados = new Set<string>();
  for (const titulo of titulos) {
    const t = titulo
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .toLowerCase();
    for (const [re, rotulo] of TEMAS_DO_RADAR) if (re.test(t)) achados.add(rotulo);
  }
  return [...achados].slice(0, 6);
}

async function pickTopic(brand: BlogBrand, vertical: BlogVertical): Promise<string> {
  const { data: existing } = await supabaseAdmin
    .from("blog_posts")
    .select("title")
    .eq("brand", brand)
    .order("created_at", { ascending: false })
    .limit(30);
  const titles = ((existing ?? []) as Array<{ title: string }>).map((r) => r.title);

  // Radar de pautas: manchetes do dia nas revistas (src/lib/novidades.server.ts).
  // O texto da manchete é de terceiros e NUNCA vai para a IA: só os temas de
  // uma lista fechada que aparecem nela (temasEmAlta). Não há como um título
  // malicioso virar instrução.
  let emAlta: string[] = [];
  try {
    const { buscarNovidades } = await import("@/lib/novidades.server");
    emAlta = temasEmAlta((await buscarNovidades(9)).map((n) => n.titulo));
  } catch {
    emAlta = [];
  }

  const { aiChat } = await import("@/lib/ai/ai-router.server");
  const result = await aiChat({
    system:
      "Você é editor de conteúdo SEO. Responda SOMENTE com JSON válido: " +
      '{"topic": string, "angle": string}. Sem markdown.',
    messages: [
      {
        role: "user",
        content:
          `Proponha 1 pauta ORIGINAL para o blog da marca ${brand} (vertical ${vertical}). ` +
          `Temas já cobertos (não repita): ${titles.join(" | ") || "nenhum ainda"}. ` +
          "Foco: dicas práticas para donos de estabelecimento gerenciarem agenda e clientes." +
          (emAlta.length
            ? ` Temas em alta nas revistas hoje (só inspiração, escreva algo original e útil para o negócio): ${emAlta.join(", ")}.`
            : ""),
      },
    ],
    jsonMode: true,
    task: "primary",
    feature: "blog_generation_topic",
    timeoutMs: 45000,
  });
  if (!result.ok) throw new Error(`topic_generation_failed:${result.error ?? "ai_error"}`);
  try {
    const parsed = JSON.parse(result.text) as { topic?: string };
    if (!parsed.topic || parsed.topic.trim().length < 5) throw new Error("empty");
    return parsed.topic.trim();
  } catch {
    return result.text.trim().slice(0, 160);
  }
}

async function generateContent(
  topic: string,
  brand: BlogBrand,
  vertical: BlogVertical,
): Promise<GeneratedContent> {
  const { aiChat } = await import("@/lib/ai/ai-router.server");
  const result = await aiChat({
    system:
      "Você é redator profissional. Responda SOMENTE com JSON válido no formato: " +
      '{"title":string,"slug":string,"excerpt":string,"body_md":string,' +
      '"category_slug":string,"seo_title":string,"meta_description":string}. ' +
      "body_md em Markdown com 450-650 palavras, sem placeholders, sem promessas milagrosas.",
    messages: [
      {
        role: "user",
        content:
          `Escreva um post completo para o blog ${brand} (vertical ${vertical}).\n` +
          `Pauta: ${topic}\n` +
          "category_slug deve ser um de: gestao, marketing, tendencias, atendimento. " +
          "Não invente estatísticas, pesquisas, depoimentos, fontes ou garantias. " +
          "Quando não houver fonte verificável, escreva como orientação prática, sem números.",
      },
    ],
    jsonMode: true,
    task: "primary",
    feature: "blog_generation_content",
    // Geração editorial local é deliberadamente mais longa que uma resposta
    // de WhatsApp. O limite separado evita abortar um JSON válido no fim sem
    // relaxar o timeout das jornadas interativas.
    timeoutMs: 240000,
  });
  if (!result.ok) throw new Error(`content_generation_failed:${result.error ?? "ai_error"}`);
  const parsed = JSON.parse(result.text) as GeneratedContent;
  if (!parsed.title || !parsed.body_md) throw new Error("content_missing_fields");
  return parsed;
}

function todayRange(): { from: string; to: string } {
  const now = new Date();
  const from = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  const to = new Date(from.getTime() + 24 * 3600 * 1000);
  return { from: from.toISOString(), to: to.toISOString() };
}

const CURATED_COVERS: Record<BlogBrand, readonly string[]> = {
  // Marca de blog do Brizu (o enum herdado continua DZ23_BARBER no banco):
  // capas multi-ramo próprias, sem fotos só de barbearia.
  DZ23_BARBER: [
    "https://brizu.com.br/marketing/brizu/sobre-hero.webp",
    "https://brizu.com.br/marketing/brizu/sobre-estetica.webp",
    "https://brizu.com.br/marketing/brizu/sobre-unhas.webp",
    "https://brizu.com.br/marketing/brizu/sobre-pilates.webp",
    "https://brizu.com.br/marketing/brizu/sobre-salao.webp",
    "https://brizu.com.br/marketing/brizu/planos-hero.webp",
  ],
  DZ23_BEAUTY: [
    "https://dz23beleza.com.br/marketing/photo-1522337660859-02fbefca4702.webp",
    "https://dz23beleza.com.br/marketing/photo-1521590832167-7bcbfaa6381f.webp",
    "https://dz23beleza.com.br/marketing/photo-1632345031435-8727f6897d53.webp",
    "https://dz23beleza.com.br/marketing/photo-1526045478516-99145907023c.webp",
  ],
};

function curatedCover(brand: BlogBrand, seed: string): string {
  const choices = CURATED_COVERS[brand];
  let hash = 0;
  for (const char of seed) hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
  return choices[hash % choices.length];
}

/**
 * §21/§25: pipeline completo com lock. Máximo 1 post/dia por brand.
 * trigger SCHEDULER vem do cron (pg_cron+pg_net) — nunca do frontend.
 */
export async function runBlogGeneration(opts: {
  brand?: BlogBrand;
  vertical?: BlogVertical;
  trigger: "SCHEDULER" | "MANUAL";
}): Promise<{ run_id: string; status: "SUCCESS" | "FAILED" | "SKIPPED"; reason?: string }> {
  const brand: BlogBrand = opts.brand ?? PUBLIC_BLOG_BRAND;
  const vertical: BlogVertical =
    opts.vertical ?? (brand === "DZ23_BEAUTY" ? "BEAUTY" : "BARBERSHOP");

  // Lock 1: já existe run em andamento para essa brand?
  const { data: running } = await supabaseAdmin
    .from("blog_generation_runs")
    .select("id")
    .eq("brand", brand)
    .eq("status", "RUNNING")
    .limit(1);
  if (((running ?? []) as unknown[]).length > 0) {
    return { run_id: "", status: "SKIPPED", reason: "run_in_progress" };
  }

  // Lock 2: máximo 1 post por dia por brand.
  const { from, to } = todayRange();
  const { data: todaySuccess } = await supabaseAdmin
    .from("blog_generation_runs")
    .select("id")
    .eq("brand", brand)
    .eq("status", "SUCCESS")
    .gte("started_at", from)
    .lt("started_at", to)
    .limit(1);
  if (((todaySuccess ?? []) as unknown[]).length > 0) {
    return { run_id: "", status: "SKIPPED", reason: "already_generated_today" };
  }

  // Cria o run (insert serve como lock final — unique parcial por dia/brand).
  const { data: runRow, error: runErr } = await supabaseAdmin
    .from("blog_generation_runs")
    .insert({ brand, vertical, trigger: opts.trigger, status: "RUNNING" })
    .select("id")
    .single();
  if (runErr || !runRow) {
    return { run_id: "", status: "SKIPPED", reason: "run_insert_conflict" };
  }
  const runId = (runRow as { id: string }).id;

  const finish = async (
    status: "SUCCESS" | "FAILED" | "SKIPPED",
    extra?: Record<string, unknown>,
  ) => {
    await supabaseAdmin
      .from("blog_generation_runs")
      .update({
        status,
        finished_at: new Date().toISOString(),
        ...(extra ?? {}),
      })
      .eq("id", runId);
  };

  try {
    const topic = await pickTopic(brand, vertical);
    const content = await generateContent(topic, brand, vertical);

    // Categoria é obrigatória para o quality gate. Se a sugestão vier fora do
    // vocabulário, usa Gestão em vez de publicar conteúdo sem classificação.
    let categoryId: string | null = null;
    if (content.category_slug) {
      const { data: cat } = await supabaseAdmin
        .from("blog_categories")
        .select("id")
        .eq("slug", content.category_slug)
        .maybeSingle();
      categoryId = cat?.id ?? null;
    }
    if (!categoryId) {
      const { data: fallbackCategory } = await supabaseAdmin
        .from("blog_categories")
        .select("id")
        .eq("slug", "gestao")
        .maybeSingle();
      categoryId = fallbackCategory?.id ?? null;
    }

    const slug = slugify(content.slug?.trim() || content.title);
    const coverUrl = curatedCover(brand, `${topic}:${content.title}`);
    const insert = {
      title: content.title.trim().slice(0, 200),
      slug: `${slug}-${Date.now().toString(36)}`.slice(0, 96),
      excerpt: content.excerpt.trim().slice(0, 400),
      content_md: content.body_md,
      status: "draft",
      content_origin: "AI_GENERATED",
      brand,
      vertical,
      category_id: categoryId,
      cover_url: coverUrl,
      og_image_url: coverUrl,
      cover_alt: `Imagem editorial para o artigo ${content.title.trim().slice(0, 140)}`,
      seo_title: content.seo_title?.slice(0, 120) ?? null,
      seo_description: content.meta_description?.slice(0, 220) ?? null,
      generation_run_id: runId,
      generation_metadata: { topic, generated_at: new Date().toISOString() },
      failure_reason: null,
    };
    const { data: postRow, error: postErr } = await supabaseAdmin
      .from("blog_posts")
      .insert(insert)
      .select("id")
      .single();
    if (postErr || !postRow) throw new Error(`post_insert_failed:${postErr?.message ?? "?"}`);

    const postId = (postRow as { id: string }).id;
    const gate = await runQualityGate(postId);
    if (!gate.passed) {
      const reason = `quality_gate:${gate.failures.join(";")}`;
      await markFailed(postId, reason);
      await finish("FAILED", { post_id: postId, error_message: reason });
      return { run_id: runId, status: "FAILED", reason };
    }

    const publishedAt = new Date().toISOString();
    const { error: publishError } = await supabaseAdmin
      .from("blog_posts")
      .update({ status: "published", published_at: publishedAt, failure_reason: null })
      .eq("id", postId)
      .eq("status", "draft");
    if (publishError) throw new Error(`post_publish_failed:${publishError.message}`);

    await finish("SUCCESS", {
      post_id: postId,
      metadata: { topic },
    });
    logger.info("[quest.blog] generation SUCCESS", { runId, brand, vertical });
    return { run_id: runId, status: "SUCCESS" };
  } catch (e) {
    const message = e instanceof Error ? e.message.slice(0, 400) : String(e).slice(0, 400);
    await finish("FAILED", { error_message: message });
    logger.error("[quest.blog] generation FAILED", { runId, brand, message });
    return { run_id: runId, status: "FAILED", reason: message };
  }
}

export async function getGenerationStatus(): Promise<BlogGenerationStatus> {
  const enabled = (process.env.BLOG_GENERATION_ENABLED ?? "false") === "true";
  const time = process.env.BLOG_GENERATION_TIME?.trim() || "08:00";
  const timezone = process.env.BLOG_GENERATION_TIMEZONE?.trim() || DEFAULT_TZ;

  const { data: lastRun } = await supabaseAdmin
    .from("blog_generation_runs")
    .select("started_at, status, error_message")
    .order("started_at", { ascending: false })
    .limit(1)
    .maybeSingle();

  const { from, to } = todayRange();
  const { count } = await supabaseAdmin
    .from("blog_generation_runs")
    .select("id", { count: "exact", head: true })
    .eq("status", "SUCCESS")
    .gte("started_at", from)
    .lt("started_at", to);

  return {
    enabled,
    schedule: enabled ? `${time} ${timezone}` : null,
    last_run_at: (lastRun as { started_at?: string } | null)?.started_at ?? null,
    last_run_status:
      ((lastRun as { status?: string } | null)?.status as
        | "SUCCESS"
        | "FAILED"
        | "SKIPPED"
        | undefined) ?? null,
    last_error: (lastRun as { error_message?: string } | null)?.error_message ?? null,
    next_run_at: null, // calculado pelo scheduler pg_cron; informativo.
    generated_today: count ?? 0,
  };
}

/** Scheduler: publica posts com scheduled_for vencido (idempotente). */
export async function publishScheduledPosts(): Promise<number> {
  const { data } = await supabaseAdmin
    .from("blog_posts")
    .select("id")
    .eq("status", "scheduled")
    .not("scheduled_for", "is", null)
    .lte("scheduled_for", new Date().toISOString())
    .limit(20);
  let published = 0;
  for (const row of (data ?? []) as Array<{ id: string }>) {
    const gate = await runQualityGate(row.id);
    if (!gate.passed) {
      await markFailed(row.id, `quality_gate:${gate.failures.join(";")}`);
      continue;
    }
    await supabaseAdmin
      .from("blog_posts")
      .update({
        status: "published",
        published_at: new Date().toISOString(),
        scheduled_for: null,
      })
      .eq("id", row.id)
      .eq("status", "scheduled");
    published += 1;
  }
  return published;
}
