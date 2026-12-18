// Sofia Concierge — Readiness Check (PR-020).
//
// Reports operational readiness without blocking execution. Each item is a
// boolean signal; verification of typecheck/lint/build runs in CI, not here.
// No PII; aggregated metadata only.

import { lerAmbiente, type NomeDoAmbiente } from "@/lib/config/ambiente.server";
import {
  DECISAO_DE_LANCAMENTO,
  FLAGS_DA_SOFIA,
  desligadaPorDecisao,
  opcoesLigadasForaDaDecisao as ligadasForaDaDecisao,
  type Decisoes,
  type NomeDaOpcao,
} from "@/lib/sofia/sofia-flags-de-lancamento";
import type { MODULOS_SEMPRE_ATIVOS } from "@/lib/sofia/sofia-concierge-health.server";

export type ReadinessItemStatus = "pass" | "warn" | "fail" | "unknown";

export type ReadinessItem = {
  key: string;
  label: string;
  status: ReadinessItemStatus;
  detail?: string;
  /** Sem flag: roda sempre em /api/sofia/chat (lista em MODULOS_SEMPRE_ATIVOS). */
  sempreAtivo?: true;
};

export type SofiaConciergeReadiness = {
  ready: boolean;
  items: ReadinessItem[];
  evaluated_at: string;
};

function flagItem(
  key: string,
  label: string,
  envName: NomeDoAmbiente,
  decisoes: Decisoes,
): ReadinessItem {
  const ligada = lerAmbiente(envName) === "true";
  if (ligada) return { key, label, status: "pass", detail: "on" };
  // desligada por decisão de lançamento é estado bom (I1/F1)
  if (desligadaPorDecisao(envName as NomeDaOpcao, false, decisoes)) {
    return { key, label, status: "pass", detail: "desligada por decisão de lançamento" };
  }
  return { key, label, status: "warn", detail: `${envName} not set` };
}

/** o diagnóstico em homologação é esperado; qualquer outra é violação da decisão */
function detalheDasLigadas(fora: NomeDaOpcao[]): string {
  const homologacao = new Set<string>(
    FLAGS_DA_SOFIA.filter((f) => f.emHomologacao).map((f) => f.nome),
  );
  const esperadas = fora.filter((n) => homologacao.has(n));
  const violacoes = fora.filter((n) => !homologacao.has(n));
  return [
    violacoes.length ? `fora da decisão de lançamento: ${violacoes.join(", ")}` : "",
    esperadas.length ? `ligadas só para homologação: ${esperadas.join(", ")}` : "",
  ]
    .filter(Boolean)
    .join("; ");
}

/** qualquer opção ligada fora da decisão de lançamento (só os nomes) */
function opcoesLigadasForaDaDecisao(decisoes: Decisoes): ReadinessItem {
  if (Object.keys(decisoes).length === 0) {
    return {
      key: "flags_de_lancamento",
      label: "Opções no lançamento",
      status: "pass",
      detail: "sem decisão de lançamento registrada",
    };
  }
  const fora = ligadasForaDaDecisao(decisoes, (nome) => lerAmbiente(nome) === "true");
  return {
    key: "flags_de_lancamento",
    label: "Opções no lançamento",
    status: fora.length ? "warn" : "pass",
    detail: fora.length ? detalheDasLigadas(fora) : "nenhuma opção ligada",
  };
}

// o tipo da chave vem da lista única: módulo fora dela não compila aqui
function sempreAtivo(key: (typeof MODULOS_SEMPRE_ATIVOS)[number], label: string): ReadinessItem {
  return { key, label, status: "pass", detail: "sem flag: sempre ativo", sempreAtivo: true };
}

export type ReadinessProbes = {
  dashboard_ok?: boolean;
  persistence_ok?: boolean;
  cron_ok?: boolean;
  rls_ok?: boolean;
  migrations_ok?: boolean;
};

export function evaluateSofiaConciergeReadiness(
  probes: ReadinessProbes = {},
  decisoes: Decisoes = DECISAO_DE_LANCAMENTO,
): SofiaConciergeReadiness {
  const items: ReadinessItem[] = [
    flagItem("trace_mode", "Trace mode ativo", "SOFIA_TRACE_MODE", decisoes),
    // Sem flag: rodam em todo /api/sofia/chat.
    sempreAtivo("intent_engine", "Intent engine"),
    sempreAtivo("journey_engine", "Journey engine"),
    sempreAtivo("conversation_state", "Conversation state"),
    sempreAtivo("hydration", "Hydration"),
    flagItem("decision_hints", "Decision hints", "SOFIA_DECISION_HINTS_ENABLED", decisoes),
    flagItem("prompt_guidance", "Prompt guidance", "SOFIA_PROMPT_GUIDANCE_ENABLED", decisoes),
    flagItem("briefing", "Briefing engine", "SOFIA_BRIEFING_ENABLED", decisoes),
    // a mesma flag que o cache de verdade lê (sofia-turn-cache.server.ts)
    flagItem("turn_cache", "Turn cache", "SOFIA_TURN_CACHE", decisoes),
    sempreAtivo("conversation_quality", "Conversation quality"),
    opcoesLigadasForaDaDecisao(decisoes),
    {
      key: "dashboard",
      label: "Dashboard funcionando",
      status: probes.dashboard_ok === false ? "fail" : "pass",
    },
    {
      key: "persistence",
      label: "Persistência sofia_quality_events",
      status: probes.persistence_ok === false ? "fail" : "pass",
    },
    // R50: pela rotina real no banco (brizu-limpeza-sofia). Sem prova de que a
    // limpeza roda, "fail" (e a prontidão cai); sem leitura, "unknown", que
    // também tira o "pronta" (antes passava sem ninguém conferir)
    {
      key: "cron",
      label: "Rotina de limpeza da Sofia (brizu-limpeza-sofia)",
      status: probes.cron_ok === true ? "pass" : probes.cron_ok === false ? "fail" : "unknown",
      detail:
        probes.cron_ok === true
          ? "agendada e com execução bem-sucedida nas últimas 30 h"
          : probes.cron_ok === false
            ? "não agendada, com falha ou sem execução bem-sucedida nas últimas 30 h"
            : "em espera: estado não lido ou ainda sem execução concluída",
    },
    {
      key: "rls",
      label: "RLS válida nas tabelas Sofia",
      status: probes.rls_ok === false ? "fail" : "pass",
    },
    {
      key: "migrations",
      label: "Migrations aplicadas",
      status: probes.migrations_ok === false ? "fail" : "pass",
    },
    { key: "typecheck", label: "Typecheck verde", status: "unknown", detail: "verificado em CI" },
    { key: "lint", label: "Lint verde", status: "unknown", detail: "verificado em CI" },
    { key: "build", label: "Build verde", status: "unknown", detail: "verificado em CI" },
  ];

  // pronta só sem falha E com a limpeza comprovada (a retenção é dever de LGPD)
  const ready =
    !items.some((i) => i.status === "fail") &&
    items.some((i) => i.key === "cron" && i.status === "pass");
  return { ready, items, evaluated_at: new Date().toISOString() };
}
