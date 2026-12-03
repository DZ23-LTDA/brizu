import { logger } from "@/lib/logger";
import {
  imageExtensionForMime,
  MEDIA_BUCKET_UPLOAD_LIMIT_BYTES,
  validateImageUploadBytes,
} from "@/lib/media/image-upload-boundary";
import { createOptimizedSignedImageUrl } from "@/lib/media/storage-image-delivery";
// SERVER-ONLY: Sofia content generator (plain helper, no RPC).
const TOPICS = [
  "Tendências de cortes masculinos modernos",
  "Como cuidar da barba longa: rotina completa",
  "Marketing digital para negócios de beleza e bem-estar: 7 estratégias",
  "Fidelização de clientes em salões, barbearias e estúdios: programas que funcionam",
  "Gestão financeira de negócios de beleza para iniciantes",
  "Pigmentação de barba: técnicas e cuidados",
  "WhatsApp para negócios de beleza e bem-estar: como reduzir no-show",
  "Atendimento humanizado: o diferencial competitivo",
  "Equipamentos essenciais para barbearia em 2026",
  "Comissionamento de profissionais: modelos justos",
  "Estética masculina: novos serviços em alta",
  "Como precificar serviços de beleza e bem-estar",
];

function slugify(s: string) {
  return s
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 80);
}

export async function runSofiaContentEngine(): Promise<{
  ok: boolean;
  error?: string;
  post?: { id: string; slug: string; title: string } | null;
  topic?: string;
}> {
  // Provedores são resolvidos pelo router central (OpenAI primário + fallbacks).
  // A geração de imagem continua usando o caminho Gemini/Lovable porque OpenAI
  // exige endpoint dedicado (/images/generations); essa parte é best-effort.

  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  const topic = TOPICS[Math.floor(Math.random() * TOPICS.length)];

  const prompt = `Você é a Sofia, especialista em beleza, estética, bem-estar e gestão.
Escreva um artigo de blog em PT-BR sobre: "${topic}".

Retorne APENAS JSON válido (sem markdown wrapper) com este formato:
{
  "title": "título atrativo até 60 chars",
  "excerpt": "resumo até 160 chars",
  "content_md": "conteúdo completo em markdown, com H2/H3, listas, 600-1000 palavras",
  "seo_title": "título SEO até 60 chars",
  "seo_description": "meta description até 160 chars",
  "reading_minutes": 5
}`;

  let json: {
    title: string;
    excerpt: string;
    content_md: string;
    seo_title: string;
    seo_description: string;
    reading_minutes: number;
  };
  try {
    const { aiChat } = await import("@/lib/ai/ai-router.server");
    const aiRes = await aiChat({
      system: "Responda APENAS JSON válido, sem markdown.",
      messages: [{ role: "user", content: prompt }],
      task: "primary",
      jsonMode: true,
      feature: "sofia_content_blog",
    });
    if (!aiRes.ok) {
      logger.error("[sofia-content] router", aiRes.error);
      return { ok: false, error: aiRes.error ?? "router_error" };
    }
    const raw = aiRes.text || "{}";
    json = JSON.parse(raw);
  } catch (e) {
    logger.error("[sofia-content] falha geração", e);
    return { ok: false, error: "falha ao gerar conteúdo" };
  }

  if (!json.title || !json.content_md) return { ok: false, error: "resposta inválida da IA" };

  const baseSlug = slugify(json.title);
  let slug = baseSlug;
  let n = 0;
  while (true) {
    const { data: existing } = await supabaseAdmin
      .from("blog_posts")
      .select("id")
      .eq("slug", slug)
      .maybeSingle();
    if (!existing) break;
    n += 1;
    slug = `${baseSlug}-${n}`;
    if (n > 5) {
      slug = `${baseSlug}-${Date.now()}`;
      break;
    }
  }

  // === Geração de imagem de capa (OpenAI primário, Lovable opcional, default local) ===
  const DEFAULT_COVER = "/defaults/blog-cover.webp";
  let coverUrl: string | null = null;

  const imgPrompt = `Editorial photography, cinematic lighting, high-end barbershop scene related to: "${topic}". Brazilian modern barbershop, masculine, premium aesthetic. No text, no letters, no watermark, no logos. Clean composition, sharp focus, 16:9.`;

  async function logUsage(args: {
    provider: string;
    model: string;
    // Vocabulário do banco (CHECK ai_usage_logs.status = ok|error). Era
    // "success", que a CHECK recusa: todo registro de uso bem-sucedido de IA
    // falhava em silêncio, deixando o controle de consumo cego no caminho feliz.
    status: "ok" | "error";
    latency: number;
    error?: string;
    fallback_from?: string;
    fallback_reason?: string;
  }) {
    try {
      await supabaseAdmin.from("ai_usage_logs").insert({
        feature: "blog_image",
        provider: args.provider,
        model: args.model,
        status: args.status,
        latency_ms: args.latency,
        error_message: args.error ?? null,
        fallback_from: args.fallback_from ?? null,
        fallback_reason: args.fallback_reason ?? null,
      });
    } catch {
      /* telemetry best-effort */
    }
  }

  async function uploadCover(bytes: Uint8Array): Promise<string | null> {
    let inspected;
    try {
      inspected = validateImageUploadBytes(bytes, {
        maxBytes: MEDIA_BUCKET_UPLOAD_LIMIT_BYTES["blog-covers"],
      });
    } catch {
      logger.warn("[sofia-content] capa de imagem rejeitada pela fronteira de mídia");
      return null;
    }
    const path = `${slug}-${Date.now()}.${imageExtensionForMime(inspected.mime)}`;
    const { error: upErr } = await supabaseAdmin.storage.from("blog-covers").upload(path, bytes, {
      contentType: inspected.mime,
      cacheControl: "31536000",
      upsert: false,
    });
    if (upErr) {
      logger.error("[sofia-content] upload capa falhou", upErr);
      return null;
    }
    return createOptimizedSignedImageUrl({
      storage: supabaseAdmin.storage,
      bucket: "blog-covers",
      path,
      expiresIn: 60 * 60 * 24 * 365 * 5,
    });
  }

  // 1) OpenAI Images API (provedor principal)
  const provider = (process.env.BLOG_IMAGE_PROVIDER ?? "openai").toLowerCase();
  const openaiKey = process.env.OPENAI_API_KEY;
  const openaiModel = process.env.OPENAI_IMAGE_MODEL ?? "gpt-image-1";
  let openaiFailReason: string | null = null;

  if (provider === "openai" && openaiKey) {
    const t0 = Date.now();
    try {
      const res = await fetch("https://api.openai.com/v1/images/generations", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${openaiKey}` },
        body: JSON.stringify({
          model: openaiModel,
          prompt: imgPrompt,
          size: "1536x1024",
          n: 1,
        }),
      });
      const latency = Date.now() - t0;
      if (res.ok) {
        const body = (await res.json()) as {
          data?: Array<{ b64_json?: string; url?: string }>;
        };
        const item = body.data?.[0];
        let bytes: Uint8Array | null = null;
        if (item?.b64_json) {
          bytes = Uint8Array.from(atob(item.b64_json), (c) => c.charCodeAt(0));
        } else if (item?.url) {
          const dl = await fetch(item.url);
          if (dl.ok) bytes = new Uint8Array(await dl.arrayBuffer());
        }
        if (bytes) {
          coverUrl = await uploadCover(bytes);
          await logUsage({ provider: "openai", model: openaiModel, status: "ok", latency });
        } else {
          openaiFailReason = "empty_response";
          await logUsage({
            provider: "openai",
            model: openaiModel,
            status: "error",
            latency,
            error: "empty_response",
          });
        }
      } else {
        openaiFailReason = `http_${res.status}`;
        await logUsage({
          provider: "openai",
          model: openaiModel,
          status: "error",
          latency,
          error: `${res.status} ${await res.text().catch(() => "")}`.slice(0, 500),
        });
      }
    } catch (e) {
      openaiFailReason = "exception";
      await logUsage({
        provider: "openai",
        model: openaiModel,
        status: "error",
        latency: Date.now() - t0,
        error: e instanceof Error ? e.message : String(e),
      });
    }
  } else if (provider === "openai" && !openaiKey) {
    openaiFailReason = "missing_openai_key";
  }

  // 2) Lovable AI Gateway (fallback opt-in)
  if (!coverUrl && (process.env.AI_ALLOW_LOVABLE_FALLBACK ?? "false") === "true") {
    const lovableKey = process.env.LOVABLE_API_KEY;
    if (lovableKey) {
      const t0 = Date.now();
      try {
        const imgRes = await fetch("https://ai.gateway.lovable.dev/v1/chat/completions", {
          method: "POST",
          headers: { "Content-Type": "application/json", "Lovable-API-Key": lovableKey },
          body: JSON.stringify({
            model: "google/gemini-2.5-flash-image-preview",
            messages: [{ role: "user", content: imgPrompt }],
            modalities: ["image", "text"],
          }),
        });
        const latency = Date.now() - t0;
        if (imgRes.ok) {
          const imgBody = (await imgRes.json()) as {
            choices?: Array<{ message?: { images?: Array<{ image_url?: { url?: string } }> } }>;
          };
          const dataUrl = imgBody.choices?.[0]?.message?.images?.[0]?.image_url?.url;
          if (dataUrl?.startsWith("data:image/")) {
            const [meta, b64] = dataUrl.split(",");
            const mime = meta.match(/data:(image\/[a-zA-Z+]+)/)?.[1] ?? "image/png";
            const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
            coverUrl = await uploadCover(bytes);
            await logUsage({
              provider: "lovable",
              model: "google/gemini-2.5-flash-image-preview",
              status: "ok",
              latency,
              fallback_from: "openai",
              fallback_reason: openaiFailReason ?? "openai_disabled",
            });
          }
        } else {
          await logUsage({
            provider: "lovable",
            model: "google/gemini-2.5-flash-image-preview",
            status: "error",
            latency,
            error: `http_${imgRes.status}`,
            fallback_from: "openai",
            fallback_reason: openaiFailReason ?? "openai_disabled",
          });
        }
      } catch (e) {
        await logUsage({
          provider: "lovable",
          model: "google/gemini-2.5-flash-image-preview",
          status: "error",
          latency: Date.now() - t0,
          error: e instanceof Error ? e.message : String(e),
          fallback_from: "openai",
          fallback_reason: openaiFailReason ?? "openai_disabled",
        });
      }
    }
  }

  // 3) Default editorial local — nunca bloqueia publicação.
  if (!coverUrl) {
    coverUrl = DEFAULT_COVER;
    await logUsage({
      provider: "default",
      model: "static",
      status: "ok",
      latency: 0,
      fallback_from: provider,
      fallback_reason: openaiFailReason ?? "all_providers_failed",
    });
  }

  const { data: inserted, error: insErr } = await supabaseAdmin
    .from("blog_posts")
    .insert({
      title: json.title.slice(0, 200),
      slug,
      excerpt: (json.excerpt ?? "").slice(0, 300),
      content_md: json.content_md,
      seo_title: (json.seo_title ?? json.title).slice(0, 70),
      seo_description: (json.seo_description ?? json.excerpt ?? "").slice(0, 180),
      reading_minutes: Math.max(1, Math.min(20, json.reading_minutes ?? 5)),
      author_name: "Sofia IA",
      status: "published",
      published_at: new Date().toISOString(),
      cover_url: coverUrl,
      og_image_url: coverUrl,
    })
    .select("id, slug, title")
    .single();

  if (insErr) {
    logger.error("[sofia-content] insert falhou", insErr);
    return { ok: false, error: insErr.message };
  }

  return { ok: true, post: inserted, topic };
}
