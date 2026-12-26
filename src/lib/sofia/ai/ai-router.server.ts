/**
 * AI Router central — único ponto de saída para qualquer chamada de IA do projeto.
 *
 * Prioridade de provedores (por padrão):
 *   1. OpenAI            (principal)
 *   2. Gemini/Google     (reserva)
 *   3. Lovable AI Gateway (somente se AI_ALLOW_LOVABLE_FALLBACK=true)
 *
 * Groq, DeepSeek e Ollama só entram na reserva se AI_FALLBACK_PROVIDERS pedir
 * (dado pessoal só vai a provedor aprovado, F27-4C).
 *
 * Todos os provedores são consumidos via OpenAI-compatible API.
 * Logs são gravados em `public.ai_usage_logs` (best-effort, nunca quebra a chamada).
 */
import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import {
  conferirIaSimulada,
  gatewayDaLovablePermitido,
  lerAmbiente,
  type NomeDoAmbiente,
} from "@/lib/config/ambiente.server";
import { logger } from "@/lib/infra/logger";
import { tipoDoErro } from "@/lib/sofia/registro-de-uso-de-ia.server";

type TaskType = "fast" | "primary" | "reasoning" | "image";
type ProviderId = "ollama" | "openai" | "gemini" | "groq" | "deepseek" | "lovable";

type ProviderCfg = {
  id: ProviderId;
  apiKey: string | undefined;
  baseURL: string;
  authHeader: "none" | "bearer" | "x-goog" | "lovable";
  models: Partial<Record<TaskType, string>>;
};

/** Lê pelo esquema: vazio ou só espaços usa o padrão (antes, `NOME=` vazio zerava o valor). */
function env(name: NomeDoAmbiente, fallback = ""): string {
  return (lerAmbiente(name) ?? fallback).trim();
}

function buildProviders(): ProviderCfg[] {
  return [
    {
      id: "ollama",
      // A URL é o opt-in explícito. O router privado não exige segredo, mas o
      // campo interno continua preenchido para participar da cadeia comum.
      apiKey: env("OLLAMA_OPENAI_BASE_URL") ? env("OLLAMA_API_KEY", "private-router") : undefined,
      baseURL: env("OLLAMA_OPENAI_BASE_URL", "http://127.0.0.1:11434/v1").replace(/\/$/, ""),
      authHeader: env("OLLAMA_API_KEY") ? "bearer" : "none",
      models: {
        primary: env("OLLAMA_MODEL_PRIMARY", "qwen3.5:4b-q4_K_M"),
        reasoning: env("OLLAMA_MODEL_REASONING", "qwen3.5:4b-q4_K_M"),
        fast: env("OLLAMA_MODEL_FAST", "qwen3.5:4b-q4_K_M"),
      },
    },
    {
      id: "openai",
      apiKey: env("OPENAI_API_KEY") || undefined,
      baseURL: "https://api.openai.com/v1",
      authHeader: "bearer",
      models: {
        primary: env("OPENAI_MODEL_PRIMARY", "gpt-4.1-mini"),
        reasoning: env("OPENAI_MODEL_REASONING", "gpt-4.1"),
        fast: env("OPENAI_MODEL_FAST", "gpt-4.1-nano"),
        image: "gpt-image-1",
      },
    },
    {
      id: "gemini",
      apiKey: env("GEMINI_API_KEY") || env("GOOGLE_API_KEY") || undefined,
      baseURL: "https://generativelanguage.googleapis.com/v1beta/openai",
      authHeader: "bearer",
      models: {
        primary: "gemini-2.0-flash",
        reasoning: "gemini-2.5-pro",
        fast: "gemini-2.0-flash-lite",
        image: "gemini-2.5-flash-image-preview",
      },
    },
    {
      id: "groq",
      apiKey: env("GROQ_API_KEY") || undefined,
      baseURL: "https://api.groq.com/openai/v1",
      authHeader: "bearer",
      models: {
        primary: "llama-3.3-70b-versatile",
        reasoning: "llama-3.3-70b-versatile",
        fast: "llama-3.1-8b-instant",
      },
    },
    {
      id: "deepseek",
      apiKey: env("DEEPSEEK_API_KEY") || undefined,
      baseURL: "https://api.deepseek.com/v1",
      authHeader: "bearer",
      models: {
        primary: "deepseek-chat",
        reasoning: "deepseek-reasoner",
        fast: "deepseek-chat",
      },
    },
    {
      id: "lovable",
      apiKey: env("LOVABLE_API_KEY") || undefined,
      baseURL: "https://ai.gateway.lovable.dev/v1",
      authHeader: "lovable",
      models: {
        primary: "google/gemini-3-flash-preview",
        reasoning: "google/gemini-2.5-pro",
        fast: "google/gemini-2.5-flash-lite",
        image: "google/gemini-2.5-flash-image-preview",
      },
    },
  ];
}

export function getProviderChain(task: TaskType): ProviderCfg[] {
  // e2e da Sofia (I1/F3a): com a válvula, só a IA simulada local (conferida na partida e aqui)
  const simulada = conferirIaSimulada();
  if (simulada.simulada) {
    // a simulada só responde texto: não há modelo de imagem (erro claro em getModelForTask)
    if (task === "image") return [];
    return [
      {
        id: "ollama",
        apiKey: "ia-simulada",
        baseURL: simulada.baseURL,
        authHeader: "none",
        models: { primary: "ia-simulada", reasoning: "ia-simulada", fast: "ia-simulada" },
      },
    ];
  }
  const allowLovable = gatewayDaLovablePermitido();
  const enableFallbacks = env("AI_ENABLE_FALLBACKS", "true") === "true";
  const primary = (env("AI_PRIMARY_PROVIDER", "openai") as ProviderId) || "openai";

  const all = buildProviders().filter((p) => p.apiKey && p.models[task]);
  const ordered: ProviderCfg[] = [];
  const head = all.find((p) => p.id === primary);
  if (head) ordered.push(head);
  if (enableFallbacks) {
    // dado pessoal só vai a quem foi aprovado (F27-4C): os demais entram na
    // reserva apenas se a configuração pedir pelo nome
    const fallbackOrder = (env("AI_FALLBACK_PROVIDERS") || "openai,gemini")
      .split(",")
      .map((id) => id.trim() as ProviderId);
    if (allowLovable) fallbackOrder.push("lovable");
    for (const id of fallbackOrder) {
      if (id === primary) continue;
      if (id === "lovable" && !allowLovable) continue;
      if (ordered.some((p) => p.id === id)) continue;
      const cfg = all.find((p) => p.id === id);
      if (cfg) ordered.push(cfg);
    }
  }
  if (!ordered.length && all.length) {
    logger.warn("ai: há provedor configurado, mas nenhum aprovado (AI_FALLBACK_PROVIDERS)", {
      configurados: all.map((p) => p.id),
    });
  }
  return ordered;
}

/**
 * OpenAI: não guarda a conversa para consulta depois, qualquer que seja a opção do projeto no
 * painel (o registro de abuso dela, até 30 dias, continua). As outras não têm o campo.
 */
function semGuardar(p: ProviderCfg, corpo: Record<string, unknown>): Record<string, unknown> {
  return p.id === "openai" ? { ...corpo, store: false } : corpo;
}

function headersFor(p: ProviderCfg): Record<string, string> {
  if (p.authHeader === "none") return { "Content-Type": "application/json" };
  if (p.authHeader === "lovable") {
    return { "Lovable-API-Key": p.apiKey!, "Content-Type": "application/json" };
  }
  return { Authorization: `Bearer ${p.apiKey}`, "Content-Type": "application/json" };
}

type ChatMessage = { role: "system" | "user" | "assistant"; content: string };

export type AIChatParams = {
  messages: ChatMessage[];
  system?: string;
  task?: TaskType;
  temperature?: number;
  jsonMode?: boolean;
  timeoutMs?: number;
  // metadata para logs
  shopId?: string | null;
  userId?: string | null;
  feature?: string;
  conversationId?: string | null;
};

type AIChatResult = {
  ok: boolean;
  text: string;
  provider: ProviderId | null;
  model: string | null;
  fallbackFrom?: ProviderId | null;
  fallbackReason?: string | null;
  latencyMs: number;
  usage?: { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number };
  error?: string;
};

async function logUsage(row: {
  shop_id?: string | null;
  user_id?: string | null;
  feature: string;
  provider: ProviderId | null;
  model: string | null;
  fallback_from?: ProviderId | null;
  fallback_reason?: string | null;
  prompt_tokens?: number | null;
  completion_tokens?: number | null;
  total_tokens?: number | null;
  latency_ms: number;
  status: "ok" | "error";
  error_message?: string | null;
}) {
  try {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    // Tipos do supabase ainda não geraram a tabela; cast é seguro pois schema corresponde.
    await (
      supabaseAdmin.from("ai_usage_logs") as unknown as {
        insert: (r: typeof row) => Promise<unknown>;
      }
    ).insert(row);
  } catch {
    /* best-effort */
  }
}

/**
 * Chat completion central com cadeia de fallback.
 */
export async function aiChat(params: AIChatParams): Promise<AIChatResult> {
  const task: TaskType = params.task ?? "primary";
  const chain = getProviderChain(task);
  const timeoutMs = params.timeoutMs ?? Number(env("AI_TIMEOUT_MS", "30000"));
  const feature = params.feature ?? "unknown";

  const fullMessages: ChatMessage[] = params.system
    ? [{ role: "system", content: params.system }, ...params.messages]
    : params.messages;

  if (chain.length === 0) {
    return {
      ok: false,
      text: "",
      provider: null,
      model: null,
      latencyMs: 0,
      error: "no_provider_available",
    };
  }

  let firstTriedProvider: ProviderId | null = null;
  let lastError = "";

  for (let i = 0; i < chain.length; i++) {
    const p = chain[i];
    const model = p.models[task]!;
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), timeoutMs);
    const startedAt = Date.now();
    try {
      const body: Record<string, unknown> = {
        model,
        messages: fullMessages,
      };
      if (params.temperature !== undefined) body.temperature = params.temperature;
      if (params.jsonMode) body.response_format = { type: "json_object" };

      const res = await fetch(`${p.baseURL}/chat/completions`, {
        method: "POST",
        headers: headersFor(p),
        body: JSON.stringify(semGuardar(p, body)),
        signal: ctrl.signal,
      });
      const latencyMs = Date.now() - startedAt;

      if (!res.ok) {
        // sem o corpo: ele pode repetir a conversa ou parte da chave
        lastError = `[${p.id}] http_${res.status}`;
        if (!firstTriedProvider) firstTriedProvider = p.id;
        await logUsage({
          shop_id: params.shopId ?? null,
          user_id: params.userId ?? null,
          feature,
          provider: p.id,
          model,
          latency_ms: latencyMs,
          status: "error",
          error_message: lastError,
        });
        // só faz fallback em erros recuperáveis
        const recoverable = res.status === 429 || res.status >= 500 || res.status === 402;
        if (!recoverable) {
          return {
            ok: false,
            text: "",
            provider: p.id,
            model,
            latencyMs,
            error: lastError,
          };
        }
        continue;
      }

      const json = (await res.json()) as {
        choices?: Array<{ message?: { content?: string } }>;
        usage?: { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number };
      };
      const text = (json.choices?.[0]?.message?.content ?? "").trim();
      const fallbackFrom = i > 0 ? firstTriedProvider : null;
      const fallbackReason = i > 0 ? lastError.slice(0, 240) : null;

      await logUsage({
        shop_id: params.shopId ?? null,
        user_id: params.userId ?? null,
        feature,
        provider: p.id,
        model,
        fallback_from: fallbackFrom,
        fallback_reason: fallbackReason,
        prompt_tokens: json.usage?.prompt_tokens ?? null,
        completion_tokens: json.usage?.completion_tokens ?? null,
        total_tokens: json.usage?.total_tokens ?? null,
        latency_ms: latencyMs,
        status: "ok",
      });

      return {
        ok: true,
        text,
        provider: p.id,
        model,
        fallbackFrom,
        fallbackReason,
        latencyMs,
        usage: json.usage,
      };
    } catch (e) {
      const latencyMs = Date.now() - startedAt;
      lastError = `[${p.id}] ${tipoDoErro(e)}`;
      if (!firstTriedProvider) firstTriedProvider = p.id;
      await logUsage({
        shop_id: params.shopId ?? null,
        user_id: params.userId ?? null,
        feature,
        provider: p.id,
        model,
        latency_ms: latencyMs,
        status: "error",
        error_message: lastError,
      });
    } finally {
      clearTimeout(t);
    }
  }

  return {
    ok: false,
    text: "",
    provider: null,
    model: null,
    fallbackFrom: firstTriedProvider,
    latencyMs: 0,
    error: lastError || "all_providers_failed",
  };
}

/**
 * Retorna um LanguageModel compatível com AI SDK (generateText / streamText)
 * apontando para o provedor PRINCIPAL para a task pedida.
 *
 * Importante: streaming não roda a cadeia de fallback automaticamente.
 * Quem precisar de fallback robusto deve usar `aiChat` (não-streaming) ou
 * implementar try/catch ao redor de streamText e chamar getModelForTask
 * com `preferProvider` diferente no retry.
 */
export function getModelForTask(task: TaskType, preferProvider?: ProviderId) {
  const chain = getProviderChain(task);
  const target = preferProvider ? chain.find((p) => p.id === preferProvider) : chain[0];
  if (!target) {
    throw new Error(
      `[ai-router] Nenhum provedor disponível para task=${task} (preferido=${preferProvider ?? "—"})`,
    );
  }
  const provider = createOpenAICompatible({
    name: `ai-router-${target.id}`,
    baseURL: target.baseURL,
    transformRequestBody: (corpo) => semGuardar(target, corpo),
    headers:
      target.authHeader === "none"
        ? {}
        : target.authHeader === "lovable"
          ? {
              "Lovable-API-Key": target.apiKey!,
              "X-Lovable-AIG-SDK": "vercel-ai-sdk",
            }
          : { Authorization: `Bearer ${target.apiKey}` },
  });
  const modelId = target.models[task]!;
  return {
    model: provider(modelId),
    providerId: target.id,
    modelId,
  };
}
