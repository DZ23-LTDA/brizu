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
import { wrapLanguageModel } from "ai";
import {
  conferirIaSimulada,
  gatewayDaLovablePermitido,
  lerAmbiente,
  type NomeDoAmbiente,
} from "@/lib/config/ambiente.server";
import { logger } from "@/lib/infra/logger";
import {
  avisarSeModeloSumiu,
  avisarSeRespostaSemModelo,
} from "@/lib/sofia/ai/modelo-indisponivel.server";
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

export const MODELO_DE_IMAGEM_OPENAI = "gpt-image-2.5-flare";
export const MODELO_DE_IMAGEM_LOVABLE = "google/gemini-nano-banana-3";

/** Lê pelo esquema: vazio ou só espaços usa o padrão (antes, `NOME=` vazio zerava o valor). */
function env(name: NomeDoAmbiente, fallback = ""): string {
  return (lerAmbiente(name) ?? fallback).trim();
}

/**
 * Modelos padrão conferidos nas páginas oficiais em 27/12/2026. O teste modelos-de-ia.test.ts reprova um padrão que já
 * esteja desligado; os que têm data marcada para sair estão no roteiro de deploy, item 0.9.
 */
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
        primary: env("OPENAI_MODEL_PRIMARY", "gpt-6-luna"),
        reasoning: env("OPENAI_MODEL_REASONING", "gpt-6-luna"),
        fast: env("OPENAI_MODEL_FAST", "gpt-6-luna"),
        image: env("OPENAI_IMAGE_MODEL", MODELO_DE_IMAGEM_OPENAI),
      },
    },
    {
      id: "gemini",
      apiKey: env("GEMINI_API_KEY") || env("GOOGLE_API_KEY") || undefined,
      baseURL: "https://generativelanguage.googleapis.com/v1beta/openai",
      authHeader: "bearer",
      models: {
        primary: env("GEMINI_MODEL_PRIMARY", "gemini-3.6-flash"),
        reasoning: env("GEMINI_MODEL_REASONING", "gemini-3.8-flash"),
        fast: env("GEMINI_MODEL_FAST", "gemini-3.5-flash-lite"),
        image: "gemini-nano-banana-3",
      },
    },
    {
      id: "groq",
      apiKey: env("GROQ_API_KEY") || undefined,
      baseURL: "https://api.groq.com/openai/v1",
      authHeader: "bearer",
      models: {
        primary: "openai/gpt-oss-120b",
        reasoning: "openai/gpt-oss-120b",
        fast: "openai/gpt-oss-20b",
      },
    },
    {
      id: "deepseek",
      apiKey: env("DEEPSEEK_API_KEY") || undefined,
      baseURL: "https://api.deepseek.com/v1",
      authHeader: "bearer",
      models: {
        primary: "deepseek-flash",
        reasoning: "deepseek-v4-pro",
        fast: "deepseek-flash",
      },
    },
    {
      id: "lovable",
      apiKey: env("LOVABLE_API_KEY") || undefined,
      baseURL: "https://ai.gateway.lovable.dev/v1",
      authHeader: "lovable",
      models: {
        primary: "google/gemini-3-flash-preview",
        reasoning: "google/gemini-3.8-flash",
        fast: "google/gemini-3.1-flash-lite",
        image: env("LOVABLE_IMAGE_MODEL", MODELO_DE_IMAGEM_LOVABLE),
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

/**
 * O raciocínio destes modelos vem ligado e conta no limite de saída: com os 220 tokens do WhatsApp, a resposta sairia
 * cortada ou vazia. Modelo fora da lista (trocado por variável) vai sem ajuste.
 */
const RACIOCINIO_DO_MODELO: Record<string, Record<string, unknown>> = {
  // nesta API, a gpt-6-luna só aceita ferramentas com o raciocínio desligado
  "gpt-6-luna": { reasoning_effort: "none" },
  // do Gemini 3 em diante não desliga
  "gemini-3.6-flash": { reasoning_effort: "low" },
  "openai/gpt-oss-120b": { reasoning_effort: "low" },
  "openai/gpt-oss-20b": { reasoning_effort: "low" },
  "deepseek-flash": { thinking: { type: "disabled" } },
};

type MensagemComFerramenta = { tool_calls?: Array<Record<string, unknown>> };

/**
 * O Gemini 3 recusa chamada de ferramenta sem a assinatura do raciocínio dele. As que outro provedor fez, antes de ele
 * assumir como reserva, não têm: vai o valor que a documentação reserva para isso
 * (aistudio.google.com/docs/thought-signatures). Em chamadas paralelas, só a primeira é assinada.
 */
function comAssinaturas(mensagens: unknown): unknown {
  if (!Array.isArray(mensagens)) return mensagens;
  return mensagens.map((m: MensagemComFerramenta) => {
    const [primeira, ...outras] = m.tool_calls ?? [];
    if (!primeira || primeira.extra_content) return m;
    const extra_content = { google: { thought_signature: "skip_thought_signature_validator" } };
    return { ...m, tool_calls: [{ ...primeira, extra_content }, ...outras] };
  });
}

/** O corpo do pedido do jeito que o provedor e o modelo aceitam. */
function corpoPara(p: ProviderCfg, corpo: Record<string, unknown>): Record<string, unknown> {
  const { max_tokens: limite, ...resto } = corpo;
  // OpenAI e Groq: o nome antigo do limite é recusado pelos modelos que raciocinam
  const campo = p.id === "openai" || p.id === "groq" ? "max_completion_tokens" : "max_tokens";
  return semGuardar(p, {
    ...resto,
    ...(p.id === "gemini" ? { messages: comAssinaturas(corpo.messages) } : {}),
    ...(limite === undefined ? {} : { [campo]: limite }),
    ...RACIOCINIO_DO_MODELO[String(corpo.model)],
  });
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
        body: JSON.stringify(corpoPara(p, body)),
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
        const semModelo = await avisarSeRespostaSemModelo(p.id, model, res);
        // só faz fallback em erros recuperáveis
        const recoverable =
          semModelo || res.status === 429 || res.status >= 500 || res.status === 402;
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

function modeloDe(p: ProviderCfg, task: TaskType) {
  return createOpenAICompatible({
    // o SDK guarda a assinatura do raciocínio do Gemini sob este nome e só a devolve se ele for "google"; sem ela, o
    // passo seguinte a uma ferramenta vai incompleto
    name: p.id === "gemini" ? "google" : `ai-router-${p.id}`,
    baseURL: p.baseURL,
    transformRequestBody: (corpo) => corpoPara(p, corpo),
    headers:
      p.authHeader === "none"
        ? {}
        : p.authHeader === "lovable"
          ? {
              "Lovable-API-Key": p.apiKey!,
              "X-Lovable-AIG-SDK": "vercel-ai-sdk",
            }
          : { Authorization: `Bearer ${p.apiKey}` },
  })(p.models[task]!);
}

/**
 * Modelo para o AI SDK (generateText / streamText).
 *
 * Se o provedor disser que o modelo não existe mais, avisa a super administração e, sem `preferProvider`, segue para o
 * próximo da cadeia; `providerId` e `modelId` passam a ser os de quem respondeu (ler no fim). As outras falhas sobem
 * para quem chamou: com `preferProvider`, é ele que percorre a cadeia.
 */
export function getModelForTask(task: TaskType, preferProvider?: ProviderId) {
  const chain = getProviderChain(task);
  const alvos = preferProvider ? chain.filter((p) => p.id === preferProvider) : chain;
  if (!alvos[0]) {
    throw new Error(
      `[ai-router] Nenhum provedor disponível para task=${task} (preferido=${preferProvider ?? "—"})`,
    );
  }
  type Modelo = ReturnType<typeof modeloDe>;
  let atual = 0;
  let modelo = modeloDe(alvos[0], task);

  async function pedir<T>(chamar: (m: Modelo) => PromiseLike<T>): Promise<T> {
    for (;;) {
      try {
        return await chamar(modelo);
      } catch (e) {
        const { statusCode, responseBody } = (e ?? {}) as {
          statusCode?: number;
          responseBody?: string;
        };
        const { providerId, modelId } = escolhido;
        const sumiu = await avisarSeModeloSumiu(providerId, modelId, statusCode, responseBody);
        const proximo = alvos[atual + 1];
        if (!sumiu || !proximo) throw e;
        atual++;
        modelo = modeloDe(proximo, task);
        escolhido.providerId = proximo.id;
        escolhido.modelId = proximo.models[task]!;
      }
    }
  }

  const escolhido = {
    model: wrapLanguageModel({
      model: modelo,
      middleware: {
        specificationVersion: "v3",
        wrapGenerate: ({ params }) => pedir((m) => m.doGenerate(params)),
        wrapStream: ({ params }) => pedir((m) => m.doStream(params)),
      },
    }),
    providerId: alvos[0].id,
    modelId: alvos[0].models[task]!,
  };
  return escolhido;
}
