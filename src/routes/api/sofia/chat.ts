import type { MinhasComissoes } from "@/lib/financeiro/comissoes";
import { TELAS_INTERNAS_DA_SOFIA_LIBERADAS } from "@/lib/sofia/sofia-telas-internas";
import { EM_ABERTO } from "@/lib/estados-agendamento";
import { lerAmbiente } from "@/lib/config/ambiente.server";
import { FUSO_PLATAFORMA, hojeNaLoja, somarDias } from "@/lib/shop-clock";
import { logger } from "@/lib/infra/logger";
import {
  registrarUsoDeIa,
  somarConsumo,
  tipoDoErro,
} from "@/lib/sofia/registro-de-uso-de-ia.server";
import { horaDoModelo } from "@/lib/sofia/hora-do-modelo";
// Sofia streaming chat — AI SDK + Lovable Gateway + tool calling + DB persistence
import { createFileRoute } from "@tanstack/react-router";
import {
  convertToModelMessages,
  streamText,
  stepCountIs,
  tool,
  type ToolSet,
  type UIMessage,
} from "ai";
import { createClient } from "@supabase/supabase-js";
import { z } from "zod";
import { getModelForTask } from "@/lib/sofia/ai/ai-router.server";
import { checkRateLimit, tooManyRequests } from "@/lib/infra/rate-limit.server";
import { lerCorpoAte } from "@/lib/infra/corpo-limitado";
import {
  CORPO_DO_CHAT_MAX_BYTES,
  historicoDaConversa,
  mensagemNova,
} from "@/lib/sofia/sofia-chat-historico.server";
import { nomeEmLinha, REGRA_DO_DADO_DE_FERRAMENTA } from "@/lib/sofia/sofia-dado-de-fora";
import { personaDaLista } from "@/lib/sofia/sofia-personas";
import type { Database } from "@/integrations/supabase/types-helpers";
import { createSofiaTracer } from "@/lib/sofia/sofia-trace.server";
import { telefoneNacional } from "@/lib/comum/phone";
import {
  REGRAS_DE_PRIVACIDADE_DO_CHAT,
  resolverDestinoDoEnvio,
  visaoDoModelo,
} from "@/lib/sofia/sofia-chat-visao-do-modelo";
import { conferirEscopoDaThread } from "@/lib/sofia/sofia-thread-escopo.server";
import { LojaIndisponivelError, lojaDoContexto } from "@/lib/sofia/loja-do-contexto.server";
import { getOrLoad as turnCacheGetOrLoad } from "@/lib/sofia/sofia-turn-cache.server";
import { createCacheMetrics } from "@/lib/sofia/sofia-cache-metrics.server";
import { buildSofiaBriefing } from "@/lib/sofia/sofia-briefing-builder.server";
import { receitaDosAtendimentos, resumoDosPagamentos } from "@/lib/sofia/sofia-faturamento.server";
import {
  validateSofiaBriefing,
  emitBriefingValidationTrace,
} from "@/lib/sofia/sofia-briefing-validator.server";
import {
  assembleShadowPrompt,
  assembleInjectionPrompt,
} from "@/lib/sofia/sofia-prompt-assembler.server";
import {
  evaluateSofiaTurn,
  emitEvaluationTrace,
  estimateTokens,
} from "@/lib/sofia/sofia-evaluation.server";
import {
  recusaDoSegundoFator,
  recusaDoSuporte,
  sessaoDoBearer,
} from "@/lib/conta/sessao-do-bearer.server";

type SofiaContext = "customer" | "professional" | "reception" | "owner" | "platform_admin";

/** A pergunta mais longa hoje (agenda, cliente, disponibilidade, prévia) usa 4 ou 5 passos. */
const CHAT_MAX_PASSOS = 8;
/** Por passo: cerca de 900 palavras, mais que uma tela de resposta. */
const CHAT_MAX_TOKENS_DE_SAIDA = 1200;

type ChatBody = {
  messages?: unknown;
  threadId?: string;
  shopId?: string | null;
  persona?: unknown;
  context?: SofiaContext;
};

const CONTEXT_PROMPTS: Record<SofiaContext, string> = {
  customer:
    "Você é a Sofia, assistente PESSOAL do cliente. Acesse APENAS dados do próprio cliente (agendamentos, histórico, pontos, fidelidade, serviços, profissional favorito). NUNCA exponha financeiro da empresa, listas de outros clientes ou relatórios internos. Português brasileiro, tom amigável.",
  professional:
    "Você é a Sofia, assistente DO PROFISSIONAL. Acesse APENAS dados do próprio profissional (agenda pessoal, próximos clientes, comissões, histórico de atendimentos, bloqueios). NUNCA exponha financeiro global da loja, lista completa de clientes ou configurações da empresa. Português brasileiro, tom executivo.",
  reception:
    "Você é a Sofia (Recepção). Foco em agenda, clientes, CRM, WhatsApp, atendimento e agendamentos da loja ativa. PROIBIDO acessar billing, planos, financeiro estratégico e configurações críticas. Para disponibilidade/encaixe use query_availability antes de responder. Português brasileiro, tom acolhedor.",
  owner:
    "Você é a Sofia (Dono). Foco completo na loja ativa: agenda, financeiro, CRM, marketing, WhatsApp, profissionais, estoque, marketplace, relatórios. Gere insights, KPIs, previsões e alertas. NUNCA cruze dados de outras lojas. Faturamento (query_financial, query_payments) é só da dona: se a ferramenta devolver `info`, repita essa frase e não estime nem invente valores. Português brasileiro, tom estratégico.",
  platform_admin:
    "Você é a Sofia (Plataforma). Foco em tenants, usuários, planos, billing, IA, WhatsApp, logs e feature flags em nível de plataforma. NUNCA acesse dados privados de um tenant específico sem contexto explícito. Português brasileiro, tom analítico.",
};

function buildSupabase(authHeader: string | null) {
  const url = lerAmbiente("SUPABASE_URL") || import.meta.env.VITE_SUPABASE_URL;
  const key =
    lerAmbiente("SUPABASE_PUBLISHABLE_KEY") || import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY;

  return createClient<Database>(url, key, {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { headers: authHeader ? { Authorization: authHeader } : {} },
  });
}

export const Route = createFileRoute("/api/sofia/chat")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        // Fechado até o I1 fechar (sofia-telas-internas.ts), para TODOS os papéis: mesma
        // resposta, antes de qualquer leitura (nem diz se a pessoa estaria logada).
        if (!TELAS_INTERNAS_DA_SOFIA_LIBERADAS) {
          return new Response("Recurso indisponível", {
            status: 404,
            headers: { "cache-control": "no-store" },
          });
        }
        const authHeader = request.headers.get("authorization");
        if (!authHeader?.startsWith("Bearer ")) {
          return new Response("Unauthorized", { status: 401 });
        }
        // Provedor de IA é resolvido pelo router central (OPENAI primário + fallbacks).
        // Não precisamos mais validar LOVABLE_API_KEY aqui.

        const bruto = await lerCorpoAte(request, CORPO_DO_CHAT_MAX_BYTES);
        if (bruto === null) return new Response("Payload too large", { status: 413 });
        let body: ChatBody;
        try {
          body = JSON.parse(bruto) as ChatBody;
        } catch {
          return new Response("Invalid JSON", { status: 400 });
        }
        const threadId = body.threadId;
        const requestedContext = body.context ?? null;
        const requestedShopId = body.shopId ?? null;
        const persona = personaDaLista(body.persona);
        const nova = mensagemNova(body.messages);
        if (!nova) return new Response("message required", { status: 400 });

        const tracer = createSofiaTracer({
          thread_id: threadId ?? null,
          shop_id: requestedShopId,
          persona,
          context: requestedContext,
        });
        const metrics = createCacheMetrics({
          shop_id: requestedShopId,
          thread_id: threadId ?? null,
          persona,
        });
        tracer.emit("message_received", {
          requested_context: requestedContext,
          has_thread: Boolean(threadId),
        });

        const supabase = buildSupabase(authHeader);
        const { data: userData, error: userErr } = await supabase.auth.getUser();
        if (userErr || !userData.user) {
          return new Response("Unauthorized", { status: 401 });
        }
        const userId = userData.user.id;
        const sessao = await sessaoDoBearer(authHeader.slice(7));
        if (sessao === "suporte") return recusaDoSuporte();
        if (sessao === "falta_fator") return recusaDoSegundoFator();
        if (sessao !== "livre") {
          return new Response("Unavailable", { status: sessao === "encerrada" ? 401 : 503 });
        }

        // Rate limit per user: 30 messages / 60s
        const userRl = await checkRateLimit(`sofia:chat:${userId}`, 30, 60);
        if (!userRl.allowed) return tooManyRequests(userRl.retryAfter);

        // Context resolution happens later in the handler, so we defer tenant rate limits.

        // ============================================================
        // CONTEXT RESOLUTION ENGINE — FASE 102
        // Resolve and validate (context, shopId, role, scoped ids) BEFORE any tool runs.
        // No client-asserted context is trusted: every claim is verified against the DB.
        // ============================================================
        const [rolesRes, membersRes, profsRes, clientsRes] = await Promise.all([
          supabase.from("user_roles").select("role").eq("user_id", userId),
          supabase.from("shop_members").select("shop_id, role").eq("user_id", userId),
          supabase.rpc("my_professional_records"),
          supabase.from("clients").select("id, shop_id, name").eq("auth_user_id", userId),
        ]);
        // falha ao consultar o banco não é "sem vínculo": 503, nunca 403 por engano
        if (rolesRes.error || membersRes.error || profsRes.error || clientsRes.error) {
          return new Response("Context resolution unavailable", { status: 503 });
        }
        const roles = (rolesRes.data ?? []).map((r) => r.role as string);
        // REQ-TOTP-05: o papel super_admin só vale com o segundo fator; o has_role
        // da própria sessão exige aal2 no banco (migração 20261124002100)
        const { data: superAdminComMfa, error: superErr } = await supabase.rpc("has_role", {
          _user_id: userId,
          _role: "super_admin",
        });
        if (superErr) return new Response("Context resolution unavailable", { status: 503 });
        const isSuperAdmin = roles.includes("super_admin") && superAdminComMfa === true;
        const memberships = (membersRes.data ?? []) as Array<{ shop_id: string; role: string }>;
        const proRows = (
          (profsRes.data ?? []) as Array<{
            id: string;
            shop_id: string;
            active: boolean;
            name: string;
          }>
        ).filter((p) => p.active);
        const clientRows = (clientsRes.data ?? []) as Array<{
          id: string;
          shop_id: string;
          name: string;
        }>;

        type Resolved = {
          context: SofiaContext;
          role: string;
          shopId: string | null;
          shopName: string | null;
          /** shops.timezone da loja resolvida; null só sem loja (plataforma) ou se não foi lida */
          shopTimezone: string | null;
          professionalId: string | null;
          clientId: string | null;
        };

        function deriveContext(): SofiaContext {
          if (requestedContext) return requestedContext;
          if (isSuperAdmin) return "platform_admin";
          if (memberships.length > 0) {
            const m =
              memberships.find((x) => !requestedShopId || x.shop_id === requestedShopId) ??
              memberships[0];
            if (m.role === "reception") return "reception";
            return "owner";
          }
          if (proRows.length > 0) return "professional";
          if (clientRows.length > 0) return "customer";
          return "customer";
        }

        async function resolveContext(): Promise<Resolved | { error: string; status: number }> {
          const ctx = deriveContext();

          // Platform admin — no shop required, must hold super_admin role
          if (ctx === "platform_admin") {
            if (!isSuperAdmin)
              return { error: "Forbidden: platform_admin requires super_admin role", status: 403 };
            return {
              context: ctx,
              role: "super_admin",
              shopId: null,
              shopName: null,
              shopTimezone: null,
              professionalId: null,
              clientId: null,
            };
          }

          // Customer — must own a clients row in the requested shop (or pick first owned)
          if (ctx === "customer") {
            const row = requestedShopId
              ? clientRows.find((c) => c.shop_id === requestedShopId)
              : clientRows[0];
            if (!row) return { error: "Forbidden: no customer record for this shop", status: 403 };
            const shop = await turnCacheGetOrLoad({
              scope: { shopId: row.shop_id, threadId: threadId ?? null },
              resource: "shop_basic",
              tracer,
              metrics,
              loader: () => lojaDoContexto(row.shop_id),
            });
            return {
              context: ctx,
              role: "customer",
              shopId: row.shop_id,
              shopName: shop?.name ?? null,
              shopTimezone: shop?.timezone ?? null,
              professionalId: null,
              clientId: row.id,
            };
          }

          // Professional — must own an active professionals row in the requested shop
          if (ctx === "professional") {
            const row = requestedShopId
              ? proRows.find((p) => p.shop_id === requestedShopId)
              : proRows[0];
            if (!row)
              return { error: "Forbidden: not an active professional in this shop", status: 403 };
            const shop = await turnCacheGetOrLoad({
              scope: { shopId: row.shop_id, threadId: threadId ?? null },
              resource: "shop_basic",
              tracer,
              metrics,
              loader: () => lojaDoContexto(row.shop_id),
            });
            return {
              context: ctx,
              role: "professional",
              shopId: row.shop_id,
              shopName: shop?.name ?? null,
              shopTimezone: shop?.timezone ?? null,
              professionalId: row.id,
              clientId: null,
            };
          }

          // Admin contexts (reception / owner) — must be a shop_member with the matching role family
          const allowedRoles =
            ctx === "reception" ? new Set(["reception"]) : new Set(["owner", "admin", "manager"]);
          const candidates = memberships.filter((m) => allowedRoles.has(m.role));
          if (candidates.length === 0) {
            return { error: `Forbidden: no '${ctx}' membership for this user`, status: 403 };
          }
          const m = requestedShopId
            ? candidates.find((x) => x.shop_id === requestedShopId)
            : candidates[0];
          if (!m) return { error: "Forbidden: not a member of the requested shop", status: 403 };
          const shop = await turnCacheGetOrLoad({
            scope: { shopId: m.shop_id, threadId: threadId ?? null },
            resource: "shop_basic",
            tracer,
            metrics,
            loader: () => lojaDoContexto(m.shop_id),
          });
          return {
            context: ctx,
            role: m.role,
            shopId: m.shop_id,
            shopName: shop?.name ?? null,
            shopTimezone: shop?.timezone ?? null,
            professionalId: null,
            clientId: null,
          };
        }

        const resolved = await resolveContext().catch((erro: unknown) => {
          if (erro instanceof LojaIndisponivelError)
            return { error: "Shop check unavailable", status: 503 };
          throw erro;
        });
        if ("error" in resolved) {
          return new Response(resolved.error, { status: resolved.status });
        }
        const {
          context: currentContext,
          role: currentRole,
          shopId,
          shopName: currentShopName,
          shopTimezone,
          professionalId: currentProfessionalId,
          clientId: currentClientId,
        } = resolved;
        // sem ler o relógio da loja, a Sofia não fala de hoje nem prepara horário
        if (shopId && !shopTimezone) return new Response("Shop check unavailable", { status: 503 });
        // conversa da plataforma (super_admin), sem loja: relógio da plataforma
        const fuso = shopTimezone ?? FUSO_PLATAFORMA;
        // A conversa tem de ser da pessoa e ser geral ou da loja resolvida acima
        // (já validada como vínculo dela). Conferido ANTES de briefing, ferramentas
        // ou qualquer gravação: thread de outra loja ou de outra pessoa é recusada.
        if (threadId) {
          // com loja: confere também o vínculo; sem loja: conversa de plataforma, só super_admin
          // (defesa em profundidade, além do resolveContext)
          let escopo: Awaited<ReturnType<typeof conferirEscopoDaThread>>;
          try {
            escopo = await conferirEscopoDaThread(supabase, { threadId, userId, shopId });
          } catch {
            // falha ao consultar o banco não é "sem acesso": pede para tentar de novo
            return new Response("Thread check unavailable", { status: 503 });
          }
          if (!escopo.ok) {
            return new Response(
              escopo.motivo === "nao_encontrada" ? "Thread not found" : "Thread not in this shop",
              { status: escopo.motivo === "nao_encontrada" ? 404 : 403 },
            );
          }
        }
        // histórico do banco, nunca do navegador (que poderia inventar resposta da Sofia,
        // retorno de ferramenta ou instrução)
        let messages: UIMessage[];
        try {
          messages = [...(threadId ? await historicoDaConversa(supabase, threadId) : []), nova];
        } catch {
          return new Response("Thread history unavailable", { status: 503 });
        }

        // PR-011: Sofia Concierge v1 — observational intent/journey classifier.
        // Pure metadata: does NOT alter tools, prompts, or final decisions.
        // PR-012 state computation is deferred until after PR-013 hydration
        // so it can consume real (briefing + resolved context) data.
        let pr011Classification: Awaited<
          ReturnType<typeof import("@/lib/sofia/sofia-intent-classifier.server").classifySofiaTurn>
        > | null = null;
        try {
          const { classifySofiaTurn } = await import("@/lib/sofia/sofia-intent-classifier.server");
          const classification = classifySofiaTurn(messages, {
            isFirstTurn: messages.length <= 1,
            hasIdentifiedClient: requestedContext === "customer",
            hasRecentBooking: false,
          });
          pr011Classification = classification;
          tracer.emit("intent_classified", {
            intent: classification.intent,
            confidence: classification.confidence,
            signals_count: classification.signals.length,
            needs_tool: classification.needs_tool,
            recommended_next_tools: classification.recommended_next_tools,
            reason_code: classification.reason,
          });
          tracer.emit("journey_stage_classified", {
            journey_stage: classification.journey_stage,
            intent: classification.intent,
            confidence: classification.confidence,
          });
        } catch {
          // Classification must never break the request.
        }

        // Plano Vitrine (sem plano pago nem teste ativo): a Sofia e a agenda
        // são do pago. Confere no banco antes de qualquer ferramenta.
        if (shopId) {
          const { supabaseAdmin: adminPlano } =
            await import("@/integrations/supabase/client.server");
          const { data: agendaLiberada, error: erroPlano } = await adminPlano.rpc(
            "brizu_recurso_liberado",
            { _shop_id: shopId, _feature: "agenda" },
          );
          if (erroPlano) return new Response("Plan check failed", { status: 503 });
          if (agendaLiberada !== true) {
            return new Response("A Sofia faz parte do plano pago do Brizu.", { status: 402 });
          }
        }
        tracer.update({ shop_id: shopId, context: currentContext });
        tracer.emit("context_loaded", {
          role: currentRole,
          has_shop: Boolean(shopId),
          has_client: Boolean(currentClientId),
          has_professional: Boolean(currentProfessionalId),
        });

        // PR-050: Sofia Rate Limit per Tenant (Shop) and Plan
        // Checked after shopId is safely resolved.
        if (shopId) {
          const { data: settings } = await supabase
            .from("shops") // Use shops table directly since it's already in schema
            .select("ai_plan, ai_monthly_limit")
            .eq("id", shopId)
            .maybeSingle();

          const plan = (settings?.ai_plan as string) || "free";
          const limit = (settings?.ai_monthly_limit as number) || (plan === "premium" ? 5000 : 100);

          const monthKey = `sofia:tenant:monthly:${shopId}:${new Date().getUTCFullYear()}-${String(new Date().getUTCMonth() + 1).padStart(2, "0")}`;
          const tenantRl = await checkRateLimit(monthKey, limit, 2592000); // 30 days

          if (!tenantRl.allowed) {
            // Log usage even when blocked to record the attempt
            await registrarUsoDeIa({
              shopId,
              userId,
              feature: "sofia_chat",
              model: "rate_limited",
              promptTokens: 0,
              completionTokens: 0,
              totalTokens: 0,
              // A CHECK de ai_usage_logs aceita ok|error. O motivo do bloqueio vai em errorMessage.
              status: "error",
              errorMessage: `Tenant rate limit hit: ${limit}`,
            });

            return new Response(
              JSON.stringify({
                error: "tenant_rate_limit_exceeded",
                message: "A cota mensal de IA da empresa foi atingida. Fale com o administrador.",
              }),
              { status: 429, headers: { "Content-Type": "application/json" } },
            );
          }
        }

        // PR-006: Briefing Builder
        const briefingRes = await buildSofiaBriefing({
          shopId,
          threadId: threadId ?? null,
          userId,
          context: currentContext,
          role: currentRole,
          shopName: currentShopName,
          clientId: currentClientId,
          professionalId: currentProfessionalId,
          supabase,
          tracer,
          metrics,
        });
        const builtBriefing = briefingRes.briefing;
        const briefingEnabled = briefingRes.enabled;

        let briefingInjectionText: string | null = null;
        // PR-010 evaluation inputs (observability only).
        let evalBriefingValid = false;
        let evalBriefingScore = 0;
        let evalBriefingCanBeUsed = false;
        let evalInjectionTokens = 0;
        let evalInjectionApplied = false;
        // PR-016 conversation quality inputs (observability only).
        let qualityState:
          | import("@/lib/sofia/sofia-conversation-state.server").SofiaConversationState
          | null = null;
        let qualityHints:
          | import("@/lib/sofia/sofia-decision-hints.server").SofiaDecisionHints
          | null = null;
        let qualityGuidance:
          | import("@/lib/sofia/sofia-prompt-guidance.server").SofiaPromptGuidance
          | null = null;
        const briefingT0 = Date.now();
        try {
          const validation = validateSofiaBriefing({
            briefing: builtBriefing,
            expectedShopId: shopId ?? null,
            expectedThreadId: threadId ?? null,
            enabled: briefingEnabled,
          });
          emitBriefingValidationTrace(tracer, validation);
          evalBriefingValid = validation.valid;
          evalBriefingScore = validation.score;
          evalBriefingCanBeUsed = validation.briefing_can_be_used;
          // PR-008: shadow-mode prompt assembler — builds a compact block
          // and emits trace metadata only. Result is NOT injected into the
          // LLM prompt and content is never logged.
          assembleShadowPrompt({
            briefing: builtBriefing,
            validation,
            briefingEnabled,
            tracer,
          });
          // PR-009: controlled injection. Only produces text when ALL gates
          // pass (flag, validation, score, token ceiling). When the flag is
          // OFF this is a no-op and `text` stays null — prompt is unchanged.
          const injection = assembleInjectionPrompt({
            briefing: builtBriefing,
            validation,
            briefingEnabled,
            tracer,
          });
          evalInjectionTokens = injection.estimatedTokens;
          evalInjectionApplied = injection.injected;
          if (injection.injected && injection.text) {
            briefingInjectionText = injection.text;
          }
        } catch {
          // Validation/injection must never break the request.
          briefingInjectionText = null;
        }
        const evalBriefingDurationMs = Date.now() - briefingT0;

        // PR-013: Sofia Concierge — Context Hydration Engine.
        // Populates a richer StateEngineContext from Briefing + ResolveContext
        // (no DB I/O, no PII). Then PR-012 state computation runs against the
        // hydrated context. Both layers remain observability-only.
        if (pr011Classification) {
          try {
            const [{ hydrateStateEngineContext }, { computeConversationState }] = await Promise.all(
              [
                import("@/lib/sofia/sofia-conversation-hydration.server"),
                import("@/lib/sofia/sofia-conversation-state.server"),
              ],
            );
            const hydration = hydrateStateEngineContext({
              briefing: builtBriefing,
              briefingEnabled,
              resolved: {
                context: currentContext,
                role: currentRole,
                shopId,
                shopName: currentShopName,
                clientId: currentClientId,
                professionalId: currentProfessionalId,
              },
              hasPendingConfirmation: false,
              hasBookingCreated: false,
              hasRecentBooking: false,
              tracer,
            });
            const state = computeConversationState(pr011Classification, messages, hydration.ctx);
            qualityState = state;
            tracer.emit("conversation_state_computed", {
              intent: state.intent,
              journey_stage: state.journey_stage,
              known_facts_count: state.known_facts.length,
              missing_facts: state.missing_facts,
              next_step: state.next_step,
              should_ask_question: state.should_ask_question,
              should_use_tool: state.should_use_tool,
              recommended_tool: state.recommended_tool,
              confidence: state.confidence,
              reason_code: state.reason_code,
              blocking_reason: state.blocking_reason,
              hydration_quality_score: hydration.qualityScore,
              hydration_sections: hydration.hydratedSections,
            });
            // PR-014: Decision Hint Engine. Advisory-only; no tool execution,
            // no prompt mutation in this PR. Gated by SOFIA_DECISION_HINTS_ENABLED.
            try {
              const { generateDecisionHints } =
                await import("@/lib/sofia/sofia-decision-hints.server");
              const hints = generateDecisionHints({
                state,
                briefingQuality: evalBriefingScore,
                briefingCanBeUsed: evalBriefingCanBeUsed,
                contextQuality: hydration.qualityScore,
                hasBookingCreated: false,
                hasAvailabilityChecked: false,
              });
              if (hints) {
                qualityHints = hints;
                tracer.emit("decision_hints_generated", {
                  recommended_tool: hints.recommended_tool,
                  recommended_next_step: hints.recommended_next_step,
                  confidence: hints.confidence,
                  advisory_only: hints.advisory_only,
                  state_quality: state.confidence,
                  briefing_quality: evalBriefingScore,
                  context_quality: hydration.qualityScore,
                  blocking_reason: hints.blocking_reason,
                });
                // PR-015: Prompt Guidance Engine. Advisory conversational
                // block appended to system prompt when SOFIA_PROMPT_GUIDANCE_ENABLED.
                try {
                  const { buildPromptGuidance, markGuidanceApplied } =
                    await import("@/lib/sofia/sofia-prompt-guidance.server");
                  const guidance = buildPromptGuidance({
                    state,
                    hints,
                    briefingCanBeUsed: evalBriefingCanBeUsed,
                    tracer,
                  });
                  qualityGuidance = guidance;
                  if (guidance.enabled && guidance.text) {
                    const prefix = briefingInjectionText ? `${briefingInjectionText}\n\n` : "";
                    briefingInjectionText = `${prefix}${guidance.text}`;
                    markGuidanceApplied(guidance, tracer);
                  }
                } catch {
                  // Prompt guidance must never break the request.
                }
              }
            } catch {
              // Decision hints must never break the request.
            }
          } catch {
            // Hydration/state must never break the request.
          }
        }

        // PR-023: Sofia Sales Engine — Customer Profile Pipeline Integration.
        // Best-effort background persistence. Gated by
        // SOFIA_CUSTOMER_PROFILE_PERSISTENCE_ENABLED. Never blocks the
        // response, never alters Sofia behavior.
        try {
          const { runCustomerProfilePersistence, isCustomerProfilePersistenceEnabled } =
            await import("@/lib/sofia/sofia-customer-profile-pipeline.server");
          if (isCustomerProfilePersistenceEnabled() && shopId && currentClientId) {
            void runCustomerProfilePersistence({
              shopId,
              customerId: currentClientId,
              tracer,
              source: "sofia_chat",
            });
          }
        } catch {
          // Pipeline persistence must never break the request.
        }

        // PR-025: Sofia Sales Engine — Opportunity Pipeline Integration.
        // PR-026: Optional Hint Surface — when SOFIA_SALES_HINTS_ENABLED is on,
        // await the pipeline to capture detected opportunities, then build a
        // single advisory hint and append it to the prompt. Never blocks the
        // response, never alters Sofia behavior, prompts, tools, or rules.
        try {
          const { runOpportunityPipeline } =
            await import("@/lib/sofia/sofia-opportunity-pipeline.server");
          const { isSalesHintsEnabled, buildSofiaSalesHints, markSalesHintApplied } =
            await import("@/lib/sofia/sofia-sales-hints.server");
          if (shopId && currentClientId) {
            if (isSalesHintsEnabled()) {
              const pipelineResult = await runOpportunityPipeline({
                shopId,
                customerId: currentClientId,
                threadId: threadId ?? null,
                tracer,
                source: "sofia_chat",
              });
              const opps = pipelineResult.opportunities ?? [];
              const hintCtx = {
                intent: pr011Classification?.intent ?? null,
                journey_stage: pr011Classification?.journey_stage ?? null,
                conversation_state: null,
                shop_id: shopId,
                thread_id: threadId ?? null,
              };
              const hints = buildSofiaSalesHints({
                opportunities: opps,
                context: hintCtx,
                tracer,
              });
              if (hints.enabled && hints.promptBlock && hints.hint?.should_offer_now) {
                const prefix = briefingInjectionText ? `${briefingInjectionText}\n\n` : "";
                briefingInjectionText = `${prefix}${hints.promptBlock}`;
                markSalesHintApplied(hints, hintCtx, tracer);
                // PR-027: persist generated + applied events (best-effort).
                try {
                  const { persistGeneratedHint } =
                    await import("@/lib/sofia/sofia-sales-hint-persistence.server");
                  void persistGeneratedHint({
                    shopId,
                    customerId: currentClientId,
                    threadId: threadId ?? null,
                    opportunityId: null,
                    hint: hints.hint,
                    applied: true,
                    source: "sofia_chat",
                    tracer,
                  });
                } catch {
                  // never break request
                }
              } else if (hints.enabled && hints.reason !== "ok" && opps.length > 0) {
                // PR-027: persist skipped event with context for funnel metrics.
                try {
                  const { persistSkippedHint } =
                    await import("@/lib/sofia/sofia-sales-hint-persistence.server");
                  void persistSkippedHint({
                    shopId,
                    customerId: currentClientId,
                    threadId: threadId ?? null,
                    opportunityId: null,
                    reason: hints.reason,
                    opportunity: opps[0] ?? null,
                    tracer,
                    source: "sofia_chat",
                  });
                } catch {
                  // never break request
                }
              }
            } else {
              void runOpportunityPipeline({
                shopId,
                customerId: currentClientId,
                threadId: threadId ?? null,
                tracer,
                source: "sofia_chat",
              });
            }
          }
        } catch {
          // Opportunity pipeline / hint surface must never break the request.
        }

        // PR-031: Sofia Relationship Engine — Pipeline Integration.
        // Best-effort, fire-and-forget. Gated by SOFIA_RELATIONSHIP_ENGINE_ENABLED
        // (default OFF). Persistence still requires SOFIA_RELATIONSHIP_PERSISTENCE_ENABLED.
        // NEVER injects into the prompt, NEVER sends WhatsApp, NEVER creates
        // campaigns, NEVER alters Sofia behavior. Trace-only surface.
        try {
          const { runRelationshipPipeline } =
            await import("@/lib/sofia/sofia-relationship-pipeline.server");
          if (shopId && currentClientId) {
            void runRelationshipPipeline({
              shopId,
              customerId: currentClientId,
              threadId: threadId ?? null,
              context: {
                intent: pr011Classification?.intent ?? null,
                journey_stage: pr011Classification?.journey_stage ?? null,
                conversation_state: null,
              },
              tracer,
              source: "sofia_chat",
            });
          }
        } catch {
          // Relationship pipeline must never break the request.
        }

        // Tools — read-only context queries
        // Audit log helper — wraps a tool execute to record every call
        async function logAudit(
          action: string,
          params: unknown,
          status: string,
          result: unknown,
          errorMessage?: string,
          durationMs?: number,
        ) {
          try {
            const baseResult =
              typeof result === "object" && result !== null ? result : { value: result };
            // só o servidor grava o registro (20261124003371): pela sessão, a pessoa forjaria linhas
            const { supabaseAdmin: adminAuditoria } =
              await import("@/integrations/supabase/client.server");
            const { error } = await adminAuditoria.from("sofia_audit_log").insert({
              shop_id: shopId,
              user_id: userId,
              thread_id: threadId ?? null,
              persona,
              action,
              params: params as never,
              result: { ...baseResult, _duration_ms: durationMs } as never,
              status,
              error_message: errorMessage ?? null,
            } as never);
            if (error) logger.error("[sofia/audit] log failed", error);
          } catch (e) {
            logger.error("[sofia/audit] log failed", e);
          }
        }

        function audited<I, R>(
          name: string,
          fn: (input: I) => Promise<R>,
        ): (input: I) => Promise<R> {
          return async (input: I) => {
            const t0 = Date.now();
            tracer.emit("tool_started", { tool_name: name });
            try {
              const r = await fn(input);
              const dt = Date.now() - t0;
              await logAudit(name, input, "success", r, undefined, dt);
              metrics.recordToolExecution(name, dt, true);
              tracer.emit("tool_finished", {
                tool_name: name,
                execution_time_ms: dt,
                result_status: "success",
              });
              return r;
            } catch (e) {
              const dt = Date.now() - t0;
              const msg = e instanceof Error ? e.message : String(e);
              logger.error(`[sofia/tool] ✗ ${name} (${dt}ms)`, msg);
              await logAudit(name, input, "error", null, msg, dt);
              metrics.recordToolExecution(name, dt, false);
              tracer.emit("tool_failed", {
                tool_name: name,
                execution_time_ms: dt,
                result_status: "error",
              });
              throw e;
            }
          };
        }

        // Prévia das ações de agenda (agendar, cancelar, remarcar): normaliza no
        // servidor, grava no banco e devolve o nonce do botão "Confirmar". Nada é
        // executado aqui: só o clique do usuário executa (sofia-acao-agenda).
        type ModuloAcao = typeof import("@/lib/sofia/sofia-acao-agenda.server");
        async function prepararAcaoDaSofia(
          acao: "agendar" | "cancelar" | "remarcar",
          preparar: (
            escopo: { shopId: string; userId: string; threadId: string },
            contexto: "owner" | "reception" | "customer",
            m: ModuloAcao,
          ) => Promise<{
            pedido: Parameters<ModuloAcao["emitirConfirmacaoAcao"]>[3];
            resumo: Record<string, unknown>;
          }>,
        ) {
          if (!shopId) return { ok: false, error: "shop_not_found" };
          if (!threadId) {
            return {
              ok: false,
              error: "thread_required",
              message: "Abra uma conversa salva da Sofia para preparar esta ação.",
            };
          }
          if (
            currentContext !== "owner" &&
            currentContext !== "reception" &&
            currentContext !== "customer"
          ) {
            return { ok: false, error: "sofia_acao_sem_permissao" };
          }
          const m = await import("@/lib/sofia/sofia-acao-agenda.server");
          const escopo = { shopId, userId, threadId };
          try {
            const { pedido, resumo } = await preparar(escopo, currentContext, m);
            const previa = await m.emitirConfirmacaoAcao(escopo, currentContext, acao, pedido);
            return {
              status: "pending_confirmation",
              acao,
              resumo,
              confirmation: { nonce: previa.nonce, expires_at: previa.venceEm },
              note: 'Prévia pronta. O usuário precisa clicar em "Confirmar" na tela; nada foi feito ainda.',
            };
          } catch (e) {
            if (e instanceof m.PreviaRecusada) return { ok: false, error: e.motivo };
            logger.error("[sofia/acao] prévia falhou", e);
            return { ok: false, error: "internal_error" };
          }
        }

        const allTools = {
          query_agenda: tool({
            description:
              "Consulta a agenda: agendamentos, comparecimento e no-shows nos últimos N dias (default 30).",
            inputSchema: z.object({ days: z.number().int().min(1).max(90).default(30) }),
            execute: audited("query_agenda", async ({ days }: { days: number }) => {
              if (!shopId) return { error: "Nenhuma empresa selecionada." };
              const from = new Date(Date.now() - days * 86400000).toISOString();
              const { data } = await supabase
                .from("appointments")
                .select("status, starts_at, price")
                .eq("shop_id", shopId)
                .gte("starts_at", from);
              const rows = data ?? [];
              const noShows = rows.filter((r) => r.status === "no_show").length;
              const completed = rows.filter((r) => r.status === "completed").length;
              const showRate = rows.length
                ? Math.round(((rows.length - noShows) / rows.length) * 100)
                : 100;
              return {
                period_days: days,
                total: rows.length,
                completed,
                no_shows: noShows,
                show_rate_pct: showRate,
              };
            }),
          }),
          query_availability: tool({
            description:
              "Consulta horários livres reais da empresa em uma data. Use quando o usuário perguntar por disponibilidade, horários, encaixes ou agendamento.",
            inputSchema: z.object({
              date: z
                .string()
                .describe(
                  "Data no formato YYYY-MM-DD. Se o usuário não informar, use a próxima data útil provável.",
                ),
              service_id: z
                .string()
                .uuid()
                .nullable()
                .optional()
                .describe("ID do serviço, quando conhecido."),
              professional_id: z
                .string()
                .uuid()
                .nullable()
                .optional()
                .describe("ID do profissional, quando conhecido."),
            }),
            execute: audited(
              "query_availability",
              async ({
                date,
                service_id,
                professional_id,
              }: {
                date: string;
                service_id?: string | null;
                professional_id?: string | null;
              }) => {
                if (!shopId) return { error: "Nenhuma empresa selecionada." };
                const { computeShopAvailability } = await import("@/lib/availability.server");
                const { slots, notes } = await computeShopAvailability({
                  shopId,
                  dateISO: date,
                  serviceId: service_id ?? null,
                  professionalId: professional_id ?? null,
                  // P0-1: jornada completa — sem truncar a 8 slots
                  maxPerProfessional: 96,
                });
                return {
                  date,
                  count: slots.length,
                  notes,
                  // P0-1: devolver janela completa do dia (não só os 12 primeiros)
                  slots: slots.map((slot) => ({
                    starts_at: slot.starts_at,
                    ends_at: slot.ends_at,
                    label: slot.label,
                    professional_name: slot.professional_name,
                  })),
                };
              },
            ),
          }),
          query_clients: tool({
            description:
              "Lista clientes por categoria: 'vip' (mais visitas), 'at_risk' (reliability_score < 60), 'inactive' (sem agendamento recente). Cada cliente vem com client_id (a referência), primeiro nome e dados de visitas; o telefone não é enviado a você.",
            inputSchema: z.object({ kind: z.enum(["inactive", "vip", "at_risk"]) }),
            execute: audited(
              "query_clients",
              async ({ kind }: { kind: "inactive" | "vip" | "at_risk" }) => {
                if (!shopId) return { error: "Nenhuma empresa selecionada." };
                const { data } = await supabase
                  .from("clients")
                  .select("id, name, phone, reliability_score, total_no_shows, total_completed")
                  .eq("shop_id", shopId)
                  .limit(500);
                const rows = data ?? [];
                if (kind === "vip") {
                  return rows
                    .sort((a, b) => (b.total_completed ?? 0) - (a.total_completed ?? 0))
                    .slice(0, 10)
                    .map((c) => ({
                      id: c.id,
                      name: c.name,
                      visits: c.total_completed,
                      phone: c.phone,
                    }));
                }
                if (kind === "at_risk") {
                  return rows
                    .filter((c) => (c.reliability_score ?? 100) < 60)
                    .slice(0, 20)
                    .map((c) => ({
                      id: c.id,
                      name: c.name,
                      reliability_score: c.reliability_score,
                      total_no_shows: c.total_no_shows,
                    }));
                }
                const since = new Date(Date.now() - 60 * 86400000).toISOString();
                const { data: recent } = await supabase
                  .from("appointments")
                  .select("client_id")
                  .eq("shop_id", shopId)
                  .gte("starts_at", since);
                const activeIds = new Set((recent ?? []).map((r) => r.client_id).filter(Boolean));
                return rows
                  .filter((c) => !activeIds.has(c.id) && (c.total_completed ?? 0) > 0)
                  .slice(0, 20)
                  .map((c) => ({
                    id: c.id,
                    name: c.name,
                    phone: c.phone,
                    visits: c.total_completed,
                  }));
              },
            ),
            toModelOutput: visaoDoModelo("query_clients"),
          }),
          query_financial: tool({
            description:
              "Receita e ticket médio nos últimos N dias (apenas appointments completed). refunded_brl, quando vier, é o que foi devolvido a clientes no período: a receita NÃO desconta esse valor, então informe os dois.",
            inputSchema: z.object({ days: z.number().int().min(1).max(180).default(30) }),
            execute: audited("query_financial", async ({ days }: { days: number }) => {
              if (!shopId) return { error: "Nenhuma empresa selecionada." };
              // só a dona, pela RPC (R24 C): o gerente recebe a frase, sem número
              return receitaDosAtendimentos(supabase, shopId, days);
            }),
          }),
          send_whatsapp_message: tool({
            description:
              'Prepara uma mensagem de WhatsApp para um cliente (AÇÃO QUE GASTA CRÉDITO). Para cliente cadastrado informe client_id (o telefone não é enviado a você). Você NÃO envia: esta ferramenta só gera a prévia, e a tela mostra ao usuário os botões "Confirmar envio" e "Cancelar". Só o clique do usuário no botão envia. Depois de chamar, diga ao usuário para conferir a prévia e usar o botão; nunca diga que a mensagem foi enviada.',
            inputSchema: z.object({
              client_id: z
                .string()
                .uuid()
                .nullable()
                .optional()
                .describe(
                  "Referência (client_id) do cliente cadastrado, vinda de query_clients ou query_client_context. Use sempre que houver.",
                ),
              to: z
                .string()
                .min(8)
                .nullable()
                .optional()
                .describe(
                  "Só para um número que o próprio usuário digitou na conversa (E.164). Ignorado quando client_id vem.",
                ),
              text: z.string().min(2).max(1000),
            }),
            execute: audited(
              "send_whatsapp_message",
              async ({
                client_id,
                to,
                text,
              }: {
                client_id?: string | null;
                to?: string | null;
                text: string;
              }) => {
                try {
                  if (!shopId) return { status: "error", error: "Nenhuma empresa selecionada." };
                  if (!threadId) {
                    return {
                      status: "error",
                      error: "Abra uma conversa salva da Sofia para preparar um envio.",
                    };
                  }
                  // a referência vira telefone aqui, no servidor, pela ficha da loja
                  const lojaId = shopId;
                  const destino = await resolverDestinoDoEnvio({ client_id, to }, async (id) => {
                    const { data } = await supabase
                      .from("clients")
                      .select("name, phone")
                      .eq("id", id)
                      .eq("shop_id", lojaId)
                      .maybeSingle();
                    return data ?? null;
                  });
                  if (!destino.ok) return { status: "error", error: destino.erro };
                  // Só a prévia: grava no banco e devolve o nonce do botão. O envio
                  // acontece no clique de "Confirmar envio" (uso único, no servidor).
                  const { emitirConfirmacaoEnvio } =
                    await import("@/lib/sofia/sofia-envio-whatsapp.server");
                  const previa = await emitirConfirmacaoEnvio(
                    { shopId, userId, threadId },
                    { to: destino.telefone, text },
                  );
                  return {
                    status: "pending_confirmation",
                    preview: { to: previa.destino, text },
                    destinatario_nome: destino.nome,
                    confirmation: { nonce: previa.nonce, expires_at: previa.venceEm },
                    note: 'Prévia pronta. O usuário precisa clicar em "Confirmar envio" na tela; nada foi enviado ainda.',
                  };
                } catch (e) {
                  const msg = e instanceof Error ? e.message : String(e);
                  if (msg === "sofia_confirmacao_sem_permissao") {
                    return {
                      status: "error",
                      error:
                        "Você não tem permissão para enviar WhatsApp por este estabelecimento nesta conversa.",
                    };
                  }
                  if (msg === "sofia_confirmacao_conteudo_invalido") {
                    return {
                      status: "error",
                      error:
                        "Telefone ou texto inválido: use o número com DDD (8 a 15 dígitos) e um texto de 2 a 1000 caracteres.",
                    };
                  }
                  if (msg === "sofia_confirmacao_envio_em_andamento") {
                    return {
                      status: "error",
                      error:
                        "Esta mesma mensagem já foi confirmada e o envio pode estar em andamento ou ter saído. Peça para o usuário conferir no WhatsApp antes de preparar de novo.",
                    };
                  }
                  return { status: "error", error: msg };
                }
              },
            ),
            toModelOutput: visaoDoModelo("send_whatsapp_message"),
          }),
          query_professionals: tool({
            description: "Lista profissionais ativos da empresa com nome, especialidade e status.",
            inputSchema: z.object({}),
            execute: audited("query_professionals", async () => {
              if (!shopId) return { error: "Nenhuma empresa selecionada." };
              // Turn-cache: profissionais ativos são dados estáveis dentro de um turno.
              // Não cacheia disponibilidade, agendamento, pagamento ou qualquer dado dinâmico.
              return turnCacheGetOrLoad({
                scope: { shopId, threadId: threadId ?? null },
                resource: "professionals",
                tracer,
                metrics,
                loader: async () => {
                  const [{ data }, { data: comissoes, error: erroComissao }] = await Promise.all([
                    supabase
                      .from("professionals")
                      .select("id, name, active")
                      .eq("shop_id", shopId)
                      .eq("active", true)
                      .order("name"),
                    // todas para dona e administração; para o profissional, só a dele
                    supabase.rpc("brizu_comissao_dos_profissionais", { _shop_id: shopId }),
                  ]);
                  // sem a comissão a lista ainda serve; a falha fica no registro
                  if (erroComissao)
                    logger.error("[sofia] comissão não lida", { codigo: erroComissao.code });
                  const comissao = new Map(
                    (comissoes ?? []).map((c) => [c.professional_id, c.commission_pct]),
                  );
                  const professionals = (data ?? []).map((p) =>
                    comissao.has(p.id) ? { ...p, commission_pct: comissao.get(p.id) } : p,
                  );
                  return { count: professionals.length, professionals };
                },
              });
            }),
          }),
          query_loyalty: tool({
            description:
              "Resumo do programa de fidelidade: total de clientes com pontos, pontos acumulados, cashback ativo.",
            inputSchema: z.object({}),
            execute: audited("query_loyalty", async () => {
              if (!shopId) return { error: "Nenhuma empresa selecionada." };
              const { data } = await supabase
                .from("loyalty_accounts")
                .select("points, cashback_cents")
                .eq("shop_id", shopId);
              const rows = data ?? [];
              const totalPoints = rows.reduce((s, r) => s + (r.points ?? 0), 0);
              const totalCashbackBRL = rows.reduce((s, r) => s + (r.cashback_cents ?? 0), 0) / 100;
              return {
                clients_with_loyalty: rows.length,
                total_points: totalPoints,
                total_cashback_brl: Math.round(totalCashbackBRL * 100) / 100,
              };
            }),
          }),
          query_payments: tool({
            description:
              'Resumo do que foi recebido nos últimos N dias em comandas fechadas, pacotes vendidos (packages_sold, packages_brl) e mensalidades do clube (club_payments, club_brl): total, ticket médio por comanda e método mais usado. avg_ticket_per_comanda_brl é só das comandas: chame de "ticket médio por comanda". O número de comandas é comandas_closed. methods_breakdown conta partes por forma: a comanda paga em duas partes (online e no local) aparece em duas formas, então NÃO some methods_breakdown para contar comandas. O total NÃO inclui atendimento concluído sem comanda, sinal de horário ainda não atendido, gorjeta nem lançamento manual. refunded_brl, quando vier, é o que foi devolvido a clientes no período: o total NÃO desconta esse valor, então informe os dois.',
            inputSchema: z.object({ days: z.number().int().min(1).max(180).default(30) }),
            execute: audited("query_payments", async ({ days }: { days: number }) => {
              if (!shopId) return { error: "Nenhuma empresa selecionada." };
              // só a dona, pela RPC da tela de Pagamentos (R24 C): total_cents já
              // é o líquido (R27); o gerente recebe a frase, sem número
              return resumoDosPagamentos(supabase, shopId, days);
            }),
          }),
          query_client_context: tool({
            description:
              "FIX E: contexto completo de um cliente: histórico, últimos serviços, profissional favorito, no-shows, pontos de fidelidade. Use antes de sugerir/agendar. O resultado traz client_id e primeiro nome; o telefone não é enviado a você.",
            inputSchema: z.object({
              client_id: z.string().uuid().nullable().optional(),
              phone: z.string().min(8).nullable().optional(),
            }),
            execute: audited(
              "query_client_context",
              async ({
                client_id,
                phone,
              }: {
                client_id?: string | null;
                phone?: string | null;
              }) => {
                if (!shopId) return { error: "Nenhuma empresa selecionada." };
                if (!client_id && !phone) return { error: "Informe client_id ou phone." };
                const q = supabase
                  .from("clients")
                  .select(
                    "id, name, phone, reliability_score, total_no_shows, total_completed, preferred_professional_id",
                  )
                  .eq("shop_id", shopId)
                  .limit(1);
                // F23: o telefone da ficha está na forma canônica (DDD + número);
                // número fora do padrão não é de ficha nenhuma
                const fone = client_id ? null : telefoneNacional(phone);
                if (!client_id && !fone) return { found: false };
                const { data: clients } = client_id
                  ? await q.eq("id", client_id)
                  : await q.eq("phone", fone!).eq("telefone_em_conciliacao", false);
                const client = clients?.[0];
                if (!client) return { found: false };
                const { data: history } = await supabase
                  .from("appointments")
                  .select(
                    "id, starts_at, status, price, service_id, professional_id, services(name), professionals(name)",
                  )
                  .eq("shop_id", shopId)
                  .eq("client_id", client.id)
                  .order("starts_at", { ascending: false })
                  .limit(10);
                const rows = history ?? [];
                const profCount: Record<string, { id: string; name: string; n: number }> = {};
                let lastVisit: string | null = null;
                for (const r of rows) {
                  if (!lastVisit && r.status === "completed") lastVisit = r.starts_at;
                  const pid = r.professional_id;
                  if (!pid) continue;
                  const pname = (r.professionals as { name?: string } | null)?.name ?? "?";
                  profCount[pid] = profCount[pid] ?? { id: pid, name: pname, n: 0 };
                  profCount[pid].n += 1;
                }
                const favorite = Object.values(profCount).sort((a, b) => b.n - a.n)[0] ?? null;
                const { data: loyalty } = await supabase
                  .from("loyalty_accounts")
                  .select("points, cashback_cents")
                  .eq("shop_id", shopId)
                  .eq("client_id", client.id)
                  .maybeSingle();
                return {
                  found: true,
                  client: {
                    id: client.id,
                    name: client.name,
                    phone: client.phone,
                    reliability_score: client.reliability_score,
                    no_shows: client.total_no_shows,
                    completed: client.total_completed,
                    last_visit_at: lastVisit,
                    preferred_professional_id: client.preferred_professional_id,
                  },
                  favorite_professional: favorite,
                  recent: rows.map((r) => ({
                    starts_at: r.starts_at,
                    status: r.status,
                    price: r.price,
                    service: (r.services as { name?: string } | null)?.name ?? null,
                    professional: (r.professionals as { name?: string } | null)?.name ?? null,
                  })),
                  loyalty: {
                    points: loyalty?.points ?? 0,
                    cashback_brl: (loyalty?.cashback_cents ?? 0) / 100,
                  },
                };
              },
            ),
            toModelOutput: visaoDoModelo("query_client_context"),
          }),
          // Agendar, cancelar e remarcar: o modelo só PREPARA (prévia com nonce,
          // migração 20261124001990). Só o clique do usuário em "Confirmar" na tela
          // executa, no servidor, o pedido gravado (sofia-acao-agenda.server.ts).
          book_appointment: tool({
            description:
              'Prepara um agendamento (AÇÃO DE ESCRITA). Você NÃO agenda: esta ferramenta só gera a prévia (serviço, profissional, cliente, data/hora, preço do serviço cadastrado), e a tela mostra ao usuário os botões "Confirmar" e "Cancelar". Só o clique do usuário agenda. Depois de chamar, peça para conferir a prévia e usar o botão; nunca diga que o horário foi agendado. ' +
              "O fim e o preço vêm do serviço cadastrado; informe só o início. Erros possíveis: service_not_found, professional_required, invalid_date, client_not_found, sofia_acao_sem_permissao.",
            inputSchema: z.object({
              professional_id: z.string().uuid(),
              service_id: z.string().uuid(),
              starts_at: z
                .string()
                .describe("O starts_at devolvido por list_availability, sem mudar nada"),
              client_id: z.string().uuid().nullable().optional(),
              notes: z.string().max(500).nullable().optional(),
            }),
            execute: audited(
              "book_appointment",
              async (input: {
                professional_id: string;
                service_id: string;
                starts_at: string;
                client_id?: string | null;
                notes?: string | null;
              }) => {
                const hora = horaDoModelo(input.starts_at, fuso);
                if (!hora.ok) return hora;
                const pedido = { ...input, starts_at: hora.instante.toISOString() };
                return prepararAcaoDaSofia("agendar", async (escopo, contexto, m) =>
                  m.prepararAgendar(escopo, contexto, pedido, currentClientId ?? null),
                );
              },
            ),
            toModelOutput: visaoDoModelo("book_appointment"),
          }),

          cancel_appointment: tool({
            description:
              'Prepara o cancelamento de um agendamento (AÇÃO DE ESCRITA). Você NÃO cancela: esta ferramenta só gera a prévia, e a tela mostra ao usuário os botões "Confirmar" e "Cancelar". Só o clique do usuário cancela; nunca diga que foi cancelado.',
            inputSchema: z.object({
              appointment_id: z.string().uuid(),
              reason: z.string().max(300).nullable().optional(),
            }),
            execute: audited(
              "cancel_appointment",
              async (input: { appointment_id: string; reason?: string | null }) =>
                prepararAcaoDaSofia("cancelar", async (escopo, contexto, m) =>
                  m.prepararCancelar(escopo, contexto, input, currentClientId ?? null),
                ),
            ),
            toModelOutput: visaoDoModelo("cancel_appointment"),
          }),
          reschedule_appointment: tool({
            description:
              'Prepara a remarcação de um agendamento para um novo início (AÇÃO DE ESCRITA). Você NÃO remarca: esta ferramenta só gera a prévia (o fim vem da duração do serviço), e a tela mostra ao usuário os botões "Confirmar" e "Cancelar". Só o clique do usuário remarca; nunca diga que foi remarcado. Erros possíveis: appointment_not_found, invalid_date, reschedule_window_closed (dentro do prazo da política da loja: oriente a falar com a loja).',
            inputSchema: z.object({
              appointment_id: z.string().uuid(),
              starts_at: z
                .string()
                .describe(
                  "Novo início: o starts_at devolvido por list_availability, sem mudar nada",
                ),
            }),
            execute: audited(
              "reschedule_appointment",
              async (input: { appointment_id: string; starts_at: string }) => {
                const hora = horaDoModelo(input.starts_at, fuso);
                if (!hora.ok) return hora;
                const pedido = { ...input, starts_at: hora.instante.toISOString() };
                return prepararAcaoDaSofia("remarcar", async (escopo, contexto, m) =>
                  m.prepararRemarcar(escopo, contexto, pedido, currentClientId ?? null),
                );
              },
            ),
            toModelOutput: visaoDoModelo("reschedule_appointment"),
          }),
          // ===== Self-scoped tools (customer / professional) — server enforces the scope
          my_next_appointment: tool({
            description:
              "Retorna o próximo agendamento confirmado do usuário (cliente ou profissional, conforme o contexto ativo).",
            inputSchema: z.object({}),
            execute: audited("my_next_appointment", async () => {
              if (!shopId) return { error: "no_shop" };
              const q = supabase
                .from("appointments")
                .select(
                  "id, starts_at, ends_at, status, price, services(name), professionals(name), clients(name)",
                )
                .eq("shop_id", shopId)
                .gte("starts_at", new Date().toISOString())
                .in("status", [...EM_ABERTO])
                .order("starts_at", { ascending: true })
                .limit(1);
              const filtered =
                currentContext === "customer" && currentClientId
                  ? await q.eq("client_id", currentClientId)
                  : currentContext === "professional" && currentProfessionalId
                    ? await q.eq("professional_id", currentProfessionalId)
                    : { data: null };
              const row = filtered.data?.[0] ?? null;
              return row ? { found: true, appointment: row } : { found: false };
            }),
            toModelOutput: visaoDoModelo("my_next_appointment"),
          }),
          my_history: tool({
            description:
              "CUSTOMER ONLY: histórico dos últimos agendamentos do próprio cliente logado.",
            inputSchema: z.object({ limit: z.number().int().min(1).max(50).default(10) }),
            execute: audited("my_history", async ({ limit }: { limit: number }) => {
              if (currentContext !== "customer" || !currentClientId) return { error: "forbidden" };
              const { data } = await supabase
                .from("appointments")
                .select("starts_at, status, price, services(name), professionals(name)")
                .eq("shop_id", shopId!)
                .eq("client_id", currentClientId)
                .order("starts_at", { ascending: false })
                .limit(limit);
              return { count: (data ?? []).length, appointments: data ?? [] };
            }),
          }),
          my_loyalty: tool({
            description: "CUSTOMER ONLY: pontos e cashback do próprio cliente logado.",
            inputSchema: z.object({}),
            execute: audited("my_loyalty", async () => {
              if (currentContext !== "customer" || !currentClientId) return { error: "forbidden" };
              const { data } = await supabase
                .from("loyalty_accounts")
                .select("points, cashback_cents")
                .eq("shop_id", shopId!)
                .eq("client_id", currentClientId)
                .maybeSingle();
              return { points: data?.points ?? 0, cashback_brl: (data?.cashback_cents ?? 0) / 100 };
            }),
          }),
          my_commissions: tool({
            description:
              "PROFESSIONAL ONLY: comissões do próprio profissional logado nos últimos N dias.",
            inputSchema: z.object({ days: z.number().int().min(1).max(180).default(30) }),
            execute: audited("my_commissions", async ({ days }: { days: number }) => {
              if (currentContext !== "professional" || !currentProfessionalId)
                return { error: "forbidden" };
              // somadas no banco, o mesmo número da tela Minhas comissões (sem as canceladas)
              const { data, error } = await supabase.rpc("brizu_comissoes_minhas", {
                _shop_id: shopId!,
                _dias: days,
              });
              if (error) return { error: "read_failed" };
              const c = data as unknown as MinhasComissoes;
              return {
                period_days: days,
                count: c.pendentes + c.pagas,
                total_brl: (c.pendente_centavos + c.pago_centavos) / 100,
                pending_brl: c.pendente_centavos / 100,
                paid_brl: c.pago_centavos / 100,
              };
            }),
          }),
          my_agenda: tool({
            description:
              "PROFESSIONAL ONLY: próximos N agendamentos do próprio profissional logado.",
            inputSchema: z.object({ days_ahead: z.number().int().min(1).max(60).default(7) }),
            execute: audited("my_agenda", async ({ days_ahead }: { days_ahead: number }) => {
              if (currentContext !== "professional" || !currentProfessionalId)
                return { error: "forbidden" };
              const until = new Date(Date.now() + days_ahead * 86400000).toISOString();
              const { data } = await supabase
                .from("appointments")
                .select("starts_at, ends_at, status, services(name), clients(name, phone)")
                .eq("shop_id", shopId!)
                .eq("professional_id", currentProfessionalId)
                .gte("starts_at", new Date().toISOString())
                .lte("starts_at", until)
                .order("starts_at", { ascending: true });
              return { count: (data ?? []).length, appointments: data ?? [] };
            }),
            toModelOutput: visaoDoModelo("my_agenda"),
          }),
          platform_overview: tool({
            description:
              "PLATFORM ADMIN ONLY: contagem agregada de tenants/usuários/profissionais ativos em toda a plataforma. Não expõe dados privados de tenants.",
            inputSchema: z.object({}),
            execute: audited("platform_overview", async () => {
              if (currentContext !== "platform_admin") return { error: "forbidden" };
              // o contexto platform_admin já conferiu o papel com o segundo fator; a sessão não lê
              // estabelecimentos e contas dos outros (RLS) e devolveria total errado
              const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
              const { totaisDaPlataforma } = await import("@/lib/plataforma/leitura.server");
              return totaisDaPlataforma(supabaseAdmin);
            }),
          }),
        };

        // Context-driven allow-list (FASE 102). Persona is now an UI hint, not a security boundary.
        const CONTEXT_TOOLS: Record<SofiaContext, Array<keyof typeof allTools>> = {
          customer: [
            "query_availability",
            "query_professionals",
            "book_appointment",
            // remarcar o próprio agendamento (prévia + botão; o banco aplica a
            // política do cliente: reschedule_appointment_authorized, 002000)
            "reschedule_appointment",
            "my_next_appointment",
            "my_history",
            "my_loyalty",
          ],
          professional: ["my_next_appointment", "my_agenda", "my_commissions"],
          reception: [
            "query_agenda",
            "query_availability",
            "query_clients",
            "query_client_context",
            "query_professionals",
            "send_whatsapp_message",
            "book_appointment",
            "cancel_appointment",
            "reschedule_appointment",
          ],
          owner: [
            "query_agenda",
            "query_availability",
            "query_clients",
            "query_client_context",
            "query_financial",
            "query_professionals",
            "query_loyalty",
            "query_payments",
            "send_whatsapp_message",
            "book_appointment",
            "cancel_appointment",
            "reschedule_appointment",
          ],
          platform_admin: ["platform_overview"],
        };
        const allowed = new Set<string>(CONTEXT_TOOLS[currentContext]);
        const tools = Object.fromEntries(
          Object.entries(allTools).filter(([k]) => allowed.has(k)),
        ) as Partial<typeof allTools>;
        tracer.emit("tools_available", {
          tools_count: allowed.size,
          tools: [...allowed],
        });

        const picked = getModelForTask("primary");
        const model = picked.model;

        const now = new Date();
        // dia na loja pelo relógio da loja (não depende do fuso do servidor)
        const hojeLoja = hojeNaLoja(now, fuso);
        const amanhaLoja = somarDias(hojeLoja, 1);

        const contextBlock =
          `\n\n=== CONTEXTO ATIVO (resolvido pelo servidor — NÃO é negociável) ===` +
          `\nauth.uid: ${userId}` +
          `\ncurrent_context: ${currentContext}` +
          `\ncurrent_role: ${currentRole}` +
          `\ncurrent_shop_id: ${shopId ?? "—"}` +
          `\ncurrent_shop_name: ${currentShopName ? nomeEmLinha(currentShopName) : "—"}` +
          (currentClientId ? `\ncurrent_client_id: ${currentClientId}` : "") +
          (currentProfessionalId ? `\ncurrent_professional_id: ${currentProfessionalId}` : "") +
          `\nTools disponíveis neste contexto: ${[...allowed].join(", ")}` +
          `\nNUNCA tente acessar dados fora deste contexto. Se o usuário pedir algo fora do escopo, responda educadamente que não está disponível neste perfil.` +
          REGRAS_DE_PRIVACIDADE_DO_CHAT +
          REGRA_DO_DADO_DE_FERRAMENTA;

        const systemPrompt =
          CONTEXT_PROMPTS[currentContext] +
          `\n\nHoje é ${hojeLoja} no fuso ${fuso}. Amanhã é ${amanhaLoja}.` +
          contextBlock +
          (persona !== "default" ? `\nPersona UI (hint apenas): ${persona}.` : "") +
          // PR-009: briefing injection (auxiliary context only). Only present
          // when SOFIA_BRIEFING_INJECT_PROMPT=true AND every safety/score
          // gate passed. Always null otherwise → prompt unchanged.
          (briefingInjectionText ? `\n\n${briefingInjectionText}` : "");

        const { consumo, onStepFinish } = somarConsumo();
        let falha: string | null = null;
        const result = streamText({
          model,
          system: systemPrompt,
          // todas as ferramentas, não só as do perfil: o histórico que a tela reenvia passa pela
          // visão reduzida mesmo se a conversa veio de outro perfil
          messages: await convertToModelMessages(messages, { tools: allTools as ToolSet }),
          tools,
          stopWhen: stepCountIs(CHAT_MAX_PASSOS),
          maxOutputTokens: CHAT_MAX_TOKENS_DE_SAIDA,
          onStepFinish,
          onError: ({ error }) => {
            falha = tipoDoErro(error);
            logger.error("[sofia/chat] stream error", error);
          },
        });

        tracer.emit("response_sent", {});
        return result.toUIMessageStreamResponse({
          originalMessages: messages,
          onFinish: async ({ messages: finalMessages }) => {
            const snap = metrics.snapshot();
            tracer.emit("finished", {
              new_messages: Math.max(0, finalMessages.length - messages.length),
              request_total_time_ms: snap.request_total_time_ms,
              cache_totals: snap.totals,
              cache_rates: snap.rates,
              cache_by_resource: snap.by_resource,
              tools_by_name: snap.by_tool,
            });
            // PR-010: cognitive evaluation snapshot (observability only).
            try {
              const evaluation = evaluateSofiaTurn({
                briefingEnabled,
                briefingValid: evalBriefingValid,
                briefingScore: evalBriefingScore,
                briefingCanBeUsed: evalBriefingCanBeUsed,
                briefingTokens: evalInjectionTokens,
                briefingDurationMs: evalBriefingDurationMs,
                injectionApplied: evalInjectionApplied,
                systemPromptTokens: estimateTokens(systemPrompt),
                cache: snap,
              });
              emitEvaluationTrace(tracer, evaluation);
            } catch {
              // Evaluation must never break the request.
            }
            // PR-016: Conversation Quality Evaluation (observability only).
            // PR-018: Persist finished snapshot for the quality dashboard.
            try {
              const { evaluateConversationQuality, emitConversationQualityTrace } =
                await import("@/lib/sofia/sofia-conversation-quality.server");
              const quality = evaluateConversationQuality({
                state: qualityState,
                hints: qualityHints,
                guidance: qualityGuidance,
                briefingEnabled,
                briefingCanBeUsed: evalBriefingCanBeUsed,
                briefingScore: evalBriefingScore,
                cache: snap,
                conversationSteps: Math.max(0, messages.length),
              });
              emitConversationQualityTrace(tracer, quality);
              if (shopId) {
                const { persistConversationQualityFinished } =
                  await import("@/lib/sofia/sofia-quality-events.server");
                await persistConversationQualityFinished({
                  shopId,
                  userId,
                  threadId: threadId ?? null,
                  quality,
                  intent: pr011Classification?.intent ?? null,
                  journeyStage: pr011Classification?.journey_stage ?? null,
                  source: "sofia_chat",
                });
              }
            } catch {
              // Conversation quality must never break the request.
            }
            // Consumo de IA da conversa: uma linha por resposta, gravada pelo servidor (a tabela não aceita escrita pela
            // sessão), com o modelo e os tokens REAIS dos passos concluídos, também quando o provedor falha. A loja (nula na
            // conversa da plataforma) e a pessoa vêm da sessão já conferida. Falhar aqui vai ao logger e nunca derruba a resposta. O registro corre EM PARALELO com a gravação
            // das mensagens (um registro lento não atrasa o salvamento da conversa) e é aguardado no fim.
            const registroDeUso = registrarUsoDeIa({
              ...consumo,
              shopId,
              userId,
              feature: "sofia_chat",
              provider: picked.providerId,
              model: picked.modelId,
              latencyMs: snap.request_total_time_ms,
              status: falha ? "error" : "ok",
              errorMessage: falha,
            });
            if (!threadId) {
              await registroDeUso;
              return;
            }
            try {
              // Persist only the latest user message + the new assistant message(s)
              const lastUser = [...messages].reverse().find((m) => m.role === "user");
              const previousCount = messages.length;
              const newOnes = finalMessages.slice(previousCount);

              const toInsert: Array<{ thread_id: string; role: string; parts: unknown }> = [];
              if (lastUser) {
                toInsert.push({
                  thread_id: threadId,
                  role: "user",
                  parts: lastUser.parts as unknown,
                });
              }
              for (const m of newOnes) {
                toInsert.push({ thread_id: threadId, role: m.role, parts: m.parts as unknown });
              }
              if (toInsert.length) {
                const { error } = await supabase.from("sofia_messages").insert(toInsert as never);
                if (error) logger.error("[sofia/chat] persist error", error);
              }
              await supabase
                .from("sofia_threads")
                .update({ updated_at: new Date().toISOString() })
                .eq("id", threadId);
            } catch (e) {
              logger.error("[sofia/chat] onFinish exception", e);
            }
            await registroDeUso;
          },
        });
      },
    },
  },
});
