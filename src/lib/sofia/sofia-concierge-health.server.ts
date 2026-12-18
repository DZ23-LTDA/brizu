// Sofia Concierge — Health Check (PR-020).
//
// Aggregates the state of each cognitive module into a single health snapshot.
// Pure function over feature-flag/env state and (optionally) measured metrics.
// No PII; never reads user content.

import { evaluateConciergeAlerts, type ConciergeAlert } from "./sofia-concierge-alerts.server";
import { lerAmbiente, type NomeDoAmbiente } from "@/lib/config/ambiente.server";
import {
  DECISAO_DE_LANCAMENTO,
  desligadaPorDecisao,
  opcoesLigadasForaDaDecisao,
  type Decisoes,
  type NomeDaOpcao,
} from "@/lib/sofia/sofia-flags-de-lancamento";

export type HealthStatus = "HEALTHY" | "WARNING" | "CRITICAL";

export type ConciergeModuleKey =
  | "intent_engine"
  | "journey_engine"
  | "conversation_state"
  | "hydration"
  | "decision_hints"
  | "prompt_guidance"
  | "briefing"
  | "turn_cache"
  | "conversation_quality"
  | "dashboard"
  | "persistence"
  | "retention";

export type ConciergeModuleState = {
  key: ConciergeModuleKey;
  enabled: boolean;
  status: HealthStatus;
  note?: string;
  /** Sem flag: aparece ligado no painel, mas fica fora da contagem da nota. */
  sempreAtivo?: true;
  /** Desligado por decisão de lançamento (I1/F1): conta como bom na nota. */
  porDecisao?: true;
};

export type SofiaConciergeHealth = {
  status: HealthStatus;
  score: number; // 0..100
  modules: ConciergeModuleState[];
  alerts: ConciergeAlert[];
  /** opções ligadas apesar da decisão de lançamento (só os nomes) */
  opcoes_fora_da_decisao: string[];
  evaluated_at: string;
};

function flagOn(name: NomeDoAmbiente): boolean {
  return lerAmbiente(name) === "true";
}

const SEMPRE_ATIVO = "sem flag: sempre ativo em /api/sofia/chat";

/**
 * Módulos que rodam sem flag em /api/sofia/chat. Fonte única: o painel de
 * prontidão e os testes conferem contra esta lista.
 */
export const MODULOS_SEMPRE_ATIVOS = [
  "intent_engine",
  "journey_engine",
  "conversation_state",
  "hydration",
  "conversation_quality",
] as const satisfies readonly ConciergeModuleKey[];

function moduloSempreAtivo(key: ConciergeModuleKey): ConciergeModuleState {
  return { ...moduleState(key, true, SEMPRE_ATIVO), sempreAtivo: true };
}

function moduleState(
  key: ConciergeModuleKey,
  enabled: boolean,
  note?: string,
): ConciergeModuleState {
  return {
    key,
    enabled,
    status: enabled ? "HEALTHY" : "WARNING",
    note,
  };
}

export type HealthEvaluationInput = {
  metrics?: Parameters<typeof evaluateConciergeAlerts>[0];
  /** decisões de lançamento; padrão: a tabela. `{}` = nenhuma decisão (nota de antes) */
  decisoes?: Decisoes;
};

export function evaluateSofiaConciergeHealth(
  input: HealthEvaluationInput = {},
): SofiaConciergeHealth {
  const decisoes = input.decisoes ?? DECISAO_DE_LANCAMENTO;
  // flag de verdade: desligada por decisão de lançamento é estado bom
  const opcao = (key: ConciergeModuleKey, env: NomeDoAmbiente): ConciergeModuleState => {
    const ligada = flagOn(env);
    return desligadaPorDecisao(env as NomeDaOpcao, ligada, decisoes)
      ? {
          key,
          enabled: false,
          status: "HEALTHY",
          note: "desligado por decisão de lançamento",
          porDecisao: true,
        }
      : moduleState(key, ligada);
  };
  const modules: ConciergeModuleState[] = [
    // Sem flag: rodam em todo /api/sofia/chat (antes o painel lia flags que
    // nenhuma funcionalidade usava e os mostrava desligados).
    moduloSempreAtivo("intent_engine"),
    moduloSempreAtivo("journey_engine"),
    moduloSempreAtivo("conversation_state"),
    moduloSempreAtivo("hydration"),
    opcao("decision_hints", "SOFIA_DECISION_HINTS_ENABLED"),
    opcao("prompt_guidance", "SOFIA_PROMPT_GUIDANCE_ENABLED"),
    opcao("briefing", "SOFIA_BRIEFING_ENABLED"),
    // a mesma flag que o cache de verdade lê (sofia-turn-cache.server.ts)
    opcao("turn_cache", "SOFIA_TURN_CACHE"),
    moduloSempreAtivo("conversation_quality"),
    // Dashboard / persistence / retention are always available once tables exist.
    moduleState("dashboard", true, "exposed via /platform/sofia-qualidade"),
    moduleState("persistence", true, "sofia_quality_events"),
    moduleState("retention", true, "cleanup_sofia_quality_events daily"),
  ];

  const alerts = evaluateConciergeAlerts(input.metrics ?? {});
  // qualquer opção ligada fora da decisão de lançamento rebaixa a saúde, como um aviso
  const foraDaDecisao = opcoesLigadasForaDaDecisao(decisoes, (nome) => flagOn(nome));
  const critical = alerts.some((a) => a.severity === "critical");
  const warning = alerts.some((a) => a.severity === "warning") || foraDaDecisao.length > 0;

  // A nota não conta os módulos sempre ativos (sem flag): eles aparecem na lista,
  // mas ficam fora do numerador E do denominador. Contam as 4 flags e dashboard,
  // persistência e retenção (fixos em ligado). Flag desligada POR DECISÃO de
  // lançamento conta como boa (com a decisão padrão a nota é 100); flag ligada
  // fora da decisão rebaixa para WARNING. Só sem decisão registrada (`decisoes: {}`)
  // vale a conta de antes: o piso é 3/7 e, com as 4 flags ligadas, a nota é 100.
  const contados = modules.filter((m) => !m.sempreAtivo);
  // desligada por decisão conta como boa (a nota mede o que foge do combinado)
  const enabledCount = contados.filter((m) => m.enabled || m.porDecisao).length;
  const baseScore = contados.length ? Math.round((enabledCount / contados.length) * 100) : 100;
  const penalty = critical ? 30 : warning ? 15 : 0;
  const score = Math.max(0, Math.min(100, baseScore - penalty));

  const status: HealthStatus = critical
    ? "CRITICAL"
    : warning || enabledCount < contados.length - 2
      ? "WARNING"
      : "HEALTHY";

  return {
    status,
    score,
    modules,
    alerts,
    opcoes_fora_da_decisao: foraDaDecisao,
    evaluated_at: new Date().toISOString(),
  };
}
