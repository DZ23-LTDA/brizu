/**
 * Registro do consumo de IA (public.ai_usage_logs) pelo SERVIDOR.
 *
 * A tabela não tem política de INSERT para o navegador (e a 20261124003159 fecha o resto): gravar com o cliente da
 * SESSÃO da pessoa era negado em silêncio e o consumo ficava sem registro. Aqui a gravação é do servidor
 * (supabaseAdmin), com a loja e a pessoa que o CHAMADOR já conferiu pela sessão (nunca do corpo do pedido).
 *
 * Falha ao registrar nunca derruba a resposta: vai ao logger, e a próxima gravação que der certo leva junto uma marca de
 * que faltou medida (REGISTRO_PERDIDO), para a tela de custos não mostrar um mês incompleto como se fosse inteiro.
 * A cota mensal NÃO sai desta tabela (vem do checkRateLimit).
 */
import type { LanguageModelUsage } from "ai";
import type { Tables } from "@/integrations/supabase/types";
import { logger } from "@/lib/infra/logger";

export type UsoDeIa = {
  /** null = conversa da plataforma (super_admin), sem loja */
  shopId: string | null;
  /** null = quem escreveu foi o cliente pelo WhatsApp, sem conta */
  userId: string | null;
  /** de onde veio o uso (ex.: "sofia_chat") */
  feature: string;
  provider?: string | null;
  model?: string | null;
  promptTokens?: number | null;
  completionTokens?: number | null;
  totalTokens?: number | null;
  /** parte de promptTokens lida do cache do provedor, mais barata */
  cachedTokens?: number | null;
  /** duração do áudio transcrito */
  audioSegundos?: number | null;
  /** tamanho do texto virado em voz */
  caracteres?: number | null;
  fallbackFrom?: string | null;
  fallbackReason?: string | null;
  latencyMs?: number | null;
  /** a CHECK da tabela só aceita "ok" ou "error" */
  status: "ok" | "error";
  errorMessage?: string | null;
};

/** Quem gasta: o estabelecimento e, quando há conta, a pessoa. O chamador os lê da sessão ou do próprio banco. */
export type QuemUsa = Pick<UsoDeIa, "shopId" | "userId">;

/**
 * Tokens que o provedor cobra como saída. O raciocínio é cobrado como saída, mas a documentação do Gemini não diz se a API
 * compatível com a OpenAI o põe em completion_tokens; quando ele fica de fora, só o total do provedor o mostra.
 */
export function saidaCobrada(uso: {
  prompt_tokens?: number;
  completion_tokens?: number;
  total_tokens?: number;
}): number | undefined {
  const { prompt_tokens: entrada, completion_tokens: saida, total_tokens: total } = uso;
  if (entrada === undefined || total === undefined) return saida;
  return Math.max(saida ?? 0, total - entrada);
}

/**
 * Soma o consumo passo a passo (passar `onStepFinish` ao SDK). O total do SDK só existe quando a resposta termina bem;
 * numa falha no meio, os passos já cobrados pelo provedor ficam aqui. Nulo = o provedor não informou, e basta um passo sem
 * a medida para ela ficar nula: a soma dos outros passaria por conta completa.
 */
export function somarConsumo() {
  const consumo: Pick<
    UsoDeIa,
    "promptTokens" | "completionTokens" | "totalTokens" | "cachedTokens"
  > = {};
  const somar = (campo: keyof typeof consumo, tokens: number | undefined) => {
    consumo[campo] =
      tokens === undefined || consumo[campo] === null ? null : (consumo[campo] ?? 0) + tokens;
  };
  return {
    consumo,
    onStepFinish: ({ usage }: { usage: LanguageModelUsage }) => {
      // o SDK troca por zero o que o provedor não mandou e faz do total só entrada + saída: vale o que veio em raw
      const cru = (campo: string, doSdk: number | undefined) => {
        if (!usage.raw) return doSdk;
        const tokens = usage.raw[campo];
        return typeof tokens === "number" ? tokens : undefined;
      };
      const entrada = cru("prompt_tokens", usage.inputTokens);
      const total = cru("total_tokens", usage.totalTokens);
      somar("promptTokens", entrada);
      somar(
        "completionTokens",
        saidaCobrada({
          prompt_tokens: entrada,
          completion_tokens: cru("completion_tokens", usage.outputTokens),
          total_tokens: total,
        }),
      );
      somar("totalTokens", total);
      // só diminui a conta: sem ele, a entrada inteira vai pelo preço cheio
      const doCache = usage.inputTokenDetails?.cacheReadTokens;
      if (doCache !== undefined) consumo.cachedTokens = (consumo.cachedTokens ?? 0) + doCache;
    },
  };
}

/** Tipo e código HTTP do erro do provedor. Sem a mensagem, que pode repetir a conversa ou parte da chave. */
export function tipoDoErro(erro: unknown): string {
  // tentativas esgotadas: o que interessa é o último erro
  const ultimo = (erro as { lastError?: unknown } | null | undefined)?.lastError ?? erro;
  const { name, statusCode } = (ultimo ?? {}) as { name?: string; statusCode?: number };
  return [name || "Error", statusCode].filter(Boolean).join(" ");
}

/** error_message da linha que fica no lugar de um uso não gravado. A soma do banco (20261124003468) conta por ele. */
export const REGISTRO_PERDIDO = "registro_perdido";
type Marca = Pick<Tables<"ai_usage_logs">, "shop_id" | "feature" | "created_at">;
/** Usos que este processo não conseguiu gravar. Vivem na memória: se ele reiniciar antes de gravar, sobra só o log. */
let perdidos: Marca[] = [];
/** banco fora por muito tempo não pode encher a memória */
const MAXIMO_DE_PERDIDOS = 500;
/** Quem responde ao cliente espera a gravação: banco que não responde não pode segurar a resposta. */
const PRAZO_DA_GRAVACAO_MS = 5_000;

const guardarPerdido = (uso: UsoDeIa) => {
  const created_at = new Date().toISOString();
  // uma por hora basta para dizer que faltou medida: um estabelecimento movimentado não toma o lugar dos outros
  const jaMarcado = perdidos.some(
    (m) =>
      m.shop_id === uso.shopId &&
      m.feature === uso.feature &&
      m.created_at.slice(0, 13) === created_at.slice(0, 13),
  );
  if (!jaMarcado && perdidos.length < MAXIMO_DE_PERDIDOS)
    perdidos.push({ shop_id: uso.shopId, feature: uso.feature, created_at });
};

async function gravarPerdidos(): Promise<void> {
  if (perdidos.length === 0) return;
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  // sai da lista antes de gravar: duas respostas juntas não gravam a mesma marca
  const lote = perdidos;
  perdidos = [];
  try {
    const { error } = await supabaseAdmin
      .from("ai_usage_logs")
      .insert(lote.map((m) => ({ ...m, status: "error", error_message: REGISTRO_PERDIDO })))
      .abortSignal(AbortSignal.timeout(PRAZO_DA_GRAVACAO_MS));
    if (error) throw error;
  } catch (e) {
    perdidos = lote.concat(perdidos).slice(0, MAXIMO_DE_PERDIDOS);
    logger.error("[ai_usage_logs] não foi possível gravar a marca de uso perdido", e);
  }
}

export async function registrarUsoDeIa(uso: UsoDeIa): Promise<void> {
  try {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { error } = await supabaseAdmin
      .from("ai_usage_logs")
      .insert({
        shop_id: uso.shopId,
        user_id: uso.userId,
        feature: uso.feature,
        provider: uso.provider ?? null,
        model: uso.model ?? null,
        prompt_tokens: uso.promptTokens ?? null,
        completion_tokens: uso.completionTokens ?? null,
        total_tokens: uso.totalTokens ?? null,
        cached_tokens: uso.cachedTokens ?? null,
        audio_segundos: uso.audioSegundos ?? null,
        caracteres: uso.caracteres ?? null,
        fallback_from: uso.fallbackFrom ?? null,
        fallback_reason: uso.fallbackReason ?? null,
        latency_ms: uso.latencyMs != null ? Math.max(0, Math.round(uso.latencyMs)) : 0,
        status: uso.status,
        error_message: uso.errorMessage ?? null,
      })
      .abortSignal(AbortSignal.timeout(PRAZO_DA_GRAVACAO_MS));
    if (error) {
      guardarPerdido(uso);
      logger.error("[ai_usage_logs] não foi possível registrar o uso de IA", error);
      return;
    }
  } catch (e) {
    guardarPerdido(uso);
    logger.error("[ai_usage_logs] exceção ao registrar o uso de IA", e);
    return;
  }
  await gravarPerdidos();
}
