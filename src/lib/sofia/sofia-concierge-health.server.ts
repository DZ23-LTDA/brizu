// Sofia Concierge — Health Check (PR-020).
//
// Aggregates the state of each cognitive module into a single health snapshot.
// Pure function over feature-flag/env state and (optionally) measured metrics.
// No PII; never reads user content.

import { evaluateConciergeAlerts, type ConciergeAlert } from "./sofia-concierge-alerts.server";
import { lerAmbiente, type NomeDoAmbiente } from "@/lib/config/ambiente.server";
import { PRAZOS_DA_SOFIA } from "@/lib/lgpd/prazos-da-sofia";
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
  /** Respostas mortas por idade em 24 h e paradas na fila; null = estado não lido. */
  fila: {
    expiradas_por_idade_24h: number | null;
    paradas_na_fila: number | null;
    /** Saíram ao cliente e o registro no Atendimento falhou (24 h). */
    enviadas_sem_registro_24h: number | null;
    /** Envio incerto (reservado e sem registro): não reenviado, a equipe confere (24 h). */
    envios_a_revisar_24h: number | null;
  };
  /** Os 14 prazos da limpeza, do menor para o maior; null = estado não lido. */
  prazos_da_limpeza: PrazoDaLimpezaNaSaude[] | null;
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

/**
 * Estado REAL da fila e da limpeza da Sofia, lido do banco por
 * public.brizu_saude_da_fila_da_sofia (R50). Antes o painel afirmava, fixo, uma
 * limpeza diária que nada agendava.
 */
export type EstadoDaLimpezaDaSofia = {
  limpezaAgendada: boolean;
  limpezaUltimoStatus: string | null;
  limpezaUltimaExecucao: string | null;
  /** Quando a rotina foi (re)agendada: base para acusar a que nunca rodou. */
  limpezaAgendadaEm: string | null;
  /** Fuso do pg_cron (cron.timezone): o 03:30 do agendamento é nele. */
  limpezaFuso: string | null;
  expiradasPorIdade24h: number;
  /** Recebidas há mais de 17 min que ainda podem sair e nenhum claim matou: a fila está parada. */
  paradasNaFila: number;
  /** Mensagens que saíram ao cliente sem registro em whatsapp_messages (24 h). */
  enviadasSemRegistro24h: number;
  /** Respostas de envio incerto, não reenviadas e levadas à equipe (24 h). */
  enviosARevisar24h: number;
  /**
   * Os 14 prazos da limpeza como o banco tem hoje (private.brizu_retencao_sofia),
   * com as linhas que cada item tratou na última execução bem-sucedida
   * (private.brizu_limpeza_sofia_resultado, 20261124002990; null = ainda não rodou).
   */
  prazos: PrazoLidoDaLimpeza[];
};

export type PrazoLidoDaLimpeza = {
  item: string;
  ligado: boolean;
  dias: number;
  ultimasLinhas: number | null;
  ultimaExecucaoEm: string | null;
};

const ROTINA_DA_LIMPEZA = "brizu-limpeza-sofia";

/** A rotina é diária: sem execução bem-sucedida em 30 h, ela não está funcionando. */
const JANELA_DA_LIMPEZA_MS = 30 * 60 * 60 * 1000;

/** Folga de relógio entre o banco e o servidor; além dela, data no futuro não vale como prova. */
const FOLGA_DE_RELOGIO_MS = 5 * 60 * 1000;

/** Os 14 itens da tabela de prazos (private.brizu_retencao_sofia, CHECK na migração). */
const ITENS_DA_RETENCAO = [
  "action_recommendations",
  "audit_log",
  "confirmacoes",
  "customer_profiles",
  "fila_payload",
  "manager_snapshots",
  "opportunities",
  "quality_events",
  "relationship_health",
  "relationship_hint_events",
  "return_drift_snapshots",
  "return_predictions",
  "sofia_actions",
  "threads_equipe",
] as const;

/** Os itens que o R50 liga: sem eles ligados, a limpeza não cumpre o prazo decidido. */
const ITENS_OBRIGATORIOS = ["fila_payload", "confirmacoes"] as const;

/**
 * Os prazos vieram completos: os 14 itens, cada um uma vez, bem formados, e os
 * obrigatórios ligados. Configuração parcial (linha apagada) não pode passar
 * por limpeza funcionando.
 */
function prazosCompletos(bruto: unknown): boolean {
  if (!Array.isArray(bruto) || bruto.length !== ITENS_DA_RETENCAO.length) return false;
  const ligados = new Map<string, boolean>();
  for (const linha of bruto) {
    if (!linha || typeof linha !== "object") return false;
    const { item, ligado, dias } = linha as Record<string, unknown>;
    if (
      typeof item !== "string" ||
      typeof ligado !== "boolean" ||
      typeof dias !== "number" ||
      !Number.isInteger(dias) ||
      dias < 1 ||
      ligados.has(item)
    ) {
      return false;
    }
    ligados.set(item, ligado);
  }
  return (
    ITENS_DA_RETENCAO.every((i) => ligados.has(i)) &&
    ITENS_OBRIGATORIOS.every((i) => ligados.get(i) === true)
  );
}

/** Valida a resposta da RPC; qualquer formato inesperado vira null (estado não lido). */
export function lerEstadoDaLimpezaDaSofia(bruto: unknown): EstadoDaLimpezaDaSofia | null {
  if (!bruto || typeof bruto !== "object" || Array.isArray(bruto)) return null;
  const r = bruto as Record<string, unknown>;
  const textoOuNulo = (v: unknown) => (typeof v === "string" ? v : v === null ? null : undefined);
  const contagem = (v: unknown): v is number =>
    typeof v === "number" && Number.isInteger(v) && v >= 0;
  const status = textoOuNulo(r.limpeza_ultimo_status);
  const execucao = textoOuNulo(r.limpeza_ultima_execucao);
  const agendadaEm = textoOuNulo(r.limpeza_agendada_em);
  const fuso = textoOuNulo(r.limpeza_fuso);
  const expiradas = r.expiradas_por_idade_24h;
  const paradas = r.paradas_na_fila;
  const semRegistro = r.enviadas_sem_registro_24h;
  const aRevisar = r.envios_a_revisar_24h;
  if (
    typeof r.limpeza_agendada !== "boolean" ||
    status === undefined ||
    execucao === undefined ||
    agendadaEm === undefined ||
    fuso === undefined ||
    !contagem(expiradas) ||
    !contagem(paradas) ||
    !contagem(semRegistro) ||
    !contagem(aRevisar) ||
    !prazosCompletos(r.itens)
  ) {
    return null;
  }
  return {
    limpezaAgendada: r.limpeza_agendada,
    limpezaUltimoStatus: status,
    limpezaUltimaExecucao: execucao,
    limpezaAgendadaEm: agendadaEm,
    limpezaFuso: fuso,
    expiradasPorIdade24h: expiradas,
    paradasNaFila: paradas,
    enviadasSemRegistro24h: semRegistro,
    enviosARevisar24h: aRevisar,
    prazos: (r.itens as Record<string, unknown>[])
      .map((i) => ({
        item: i.item as string,
        ligado: i.ligado as boolean,
        dias: i.dias as number,
        // sem a coluna (banco antes da 2990) ou fora do formato: "ainda não rodou"
        ultimasLinhas: contagem(i.ultimas_linhas) ? i.ultimas_linhas : null,
        ultimaExecucaoEm: typeof i.ultima_execucao_em === "string" ? i.ultima_execucao_em : null,
      }))
      .sort((a, b) => a.dias - b.dias || a.item.localeCompare(b.item)),
  };
}

/** Um prazo da limpeza como a página de saúde mostra: o nome, os dias, se está ligado e a última execução. */
export type PrazoDaLimpezaNaSaude = PrazoLidoDaLimpeza & { nome: string };

function prazosParaASaude(
  estado: EstadoDaLimpezaDaSofia | null | undefined,
): PrazoDaLimpezaNaSaude[] | null {
  if (!estado) return null;
  const nomes = new Map(PRAZOS_DA_SOFIA.map((p) => [p.item as string, p.nome]));
  return estado.prazos.map((p) => ({ ...p, nome: nomes.get(p.item) ?? p.item }));
}

/**
 * Os itens em que o banco não cumpre o que a Política de Privacidade promete
 * (src/lib/lgpd/prazos-da-sofia.ts): desligado, ou com outro prazo.
 */
export function prazosForaDaPolitica(estado: EstadoDaLimpezaDaSofia | null | undefined): string[] {
  if (!estado) return [];
  const doBanco = new Map(estado.prazos.map((p) => [p.item, p]));
  return PRAZOS_DA_SOFIA.filter((p) => {
    const b = doBanco.get(p.item);
    return !b || !b.ligado || b.dias !== p.dias;
  }).map((p) => p.item);
}

type SituacaoDaLimpeza =
  | "nao_lida"
  | "nao_agendada"
  | "falhou"
  | "sem_execucao"
  | "nunca_rodou"
  | "sem_sucesso"
  | "antiga"
  | "data_futura"
  | "funciona";

function situacaoDaLimpeza(
  estado: EstadoDaLimpezaDaSofia | null | undefined,
  agora: Date,
): SituacaoDaLimpeza {
  if (!estado) return "nao_lida";
  if (!estado.limpezaAgendada) return "nao_agendada";
  if (estado.limpezaUltimoStatus === "failed") return "falhou";
  if (estado.limpezaUltimoStatus === null) {
    // em espera só nas primeiras 30 h de um agendamento com data; sem a data
    // (rotina posta fora da função de agendar) ou depois disso, é falha
    const agendada = estado.limpezaAgendadaEm ? Date.parse(estado.limpezaAgendadaEm) : NaN;
    return Number.isFinite(agendada) && agora.getTime() - agendada <= JANELA_DA_LIMPEZA_MS
      ? "sem_execucao"
      : "nunca_rodou";
  }
  if (estado.limpezaUltimoStatus !== "succeeded") return "sem_sucesso";
  const fim = estado.limpezaUltimaExecucao ? Date.parse(estado.limpezaUltimaExecucao) : NaN;
  if (!Number.isFinite(fim) || agora.getTime() - fim > JANELA_DA_LIMPEZA_MS) return "antiga";
  if (fim - agora.getTime() > FOLGA_DE_RELOGIO_MS) return "data_futura";
  return "funciona";
}

/**
 * A limpeza só conta como funcionando com prova: agendada E a última execução
 * terminou com sucesso há no máximo 30 h. Sem execução ainda, em andamento ou
 * antiga não conta (o painel não afirma o que não foi visto acontecer).
 */
export function limpezaDaSofiaFunciona(
  estado: EstadoDaLimpezaDaSofia | null | undefined,
  agora: Date = new Date(),
): boolean {
  return situacaoDaLimpeza(estado, agora) === "funciona";
}

/**
 * Para a prontidão: true = funciona; false = não agendada, falhou, sem sucesso
 * confirmado, antiga ou agendada há mais de 30 h sem nunca ter rodado;
 * undefined = não lida ou ainda sem execução concluída dentro das primeiras
 * 30 h do agendamento ("em espera", não falha).
 */
export function rotinaDaLimpezaParaProntidao(
  estado: EstadoDaLimpezaDaSofia | null | undefined,
  agora: Date = new Date(),
): boolean | undefined {
  const situacao = situacaoDaLimpeza(estado, agora);
  if (situacao === "nao_lida" || situacao === "sem_execucao") return undefined;
  return situacao === "funciona";
}

/** O 03:30 do agendamento é no fuso do pg_cron; a página diz qual, sem supor UTC. */
function horarioDoCron(estado: EstadoDaLimpezaDaSofia | null | undefined): string {
  return estado?.limpezaFuso
    ? `fuso do pg_cron: ${estado.limpezaFuso}`
    : "fuso do pg_cron não lido";
}

function moduloDaLimpeza(
  estado: EstadoDaLimpezaDaSofia | null | undefined,
  agora: Date,
): ConciergeModuleState {
  const rotina = ROTINA_DA_LIMPEZA;
  switch (situacaoDaLimpeza(estado, agora)) {
    case "nao_lida":
      return moduleState("retention", false, `estado da rotina ${rotina} não lido`);
    case "nao_agendada":
      return moduleState("retention", false, `rotina ${rotina} não agendada`);
    case "falhou":
      return moduleState(
        "retention",
        false,
        `rotina ${rotina} agendada, mas a última execução falhou`,
      );
    case "sem_execucao":
      return moduleState(
        "retention",
        false,
        `rotina ${rotina} agendada (03:30, ${horarioDoCron(estado)}), ainda sem execução concluída`,
      );
    case "nunca_rodou":
      return moduleState(
        "retention",
        false,
        estado?.limpezaAgendadaEm
          ? `rotina ${rotina} agendada em ${estado.limpezaAgendadaEm}, mas nunca concluiu uma execução`
          : `rotina ${rotina} agendada sem data de agendamento registrada e nunca concluiu uma execução`,
      );
    case "data_futura":
      return moduleState(
        "retention",
        false,
        `rotina ${rotina}: a última execução tem data no futuro (${estado?.limpezaUltimaExecucao}); relógio do banco a conferir`,
      );
    case "sem_sucesso":
      return moduleState(
        "retention",
        false,
        `rotina ${rotina} agendada, última execução sem sucesso confirmado (${estado?.limpezaUltimoStatus})`,
      );
    case "antiga":
      return moduleState(
        "retention",
        false,
        `rotina ${rotina} agendada, mas sem execução bem-sucedida nas últimas 30 h`,
      );
    case "funciona":
      return moduleState(
        "retention",
        true,
        `${rotina} diária às 03:30 (${horarioDoCron(estado)}); última execução bem-sucedida ${estado?.limpezaUltimaExecucao}`,
      );
  }
}

function alertasDaFila(estado: EstadoDaLimpezaDaSofia | null | undefined): ConciergeAlert[] {
  const alertas: ConciergeAlert[] = [];
  const expiradas = estado?.expiradasPorIdade24h ?? 0;
  if (expiradas > 0) {
    alertas.push({
      id: "sofia_fila_expirada_por_idade",
      metric: "expiradas_por_idade_24h",
      severity: "warning",
      message: `${expiradas} resposta(s) da Sofia expirada(s) por idade nas últimas 24 h (mais de 15 min na fila): a mensagem do cliente segue no Atendimento para a equipe responder`,
      value: expiradas,
      threshold: 0,
      direction: "spike",
    });
  }
  const paradas = estado?.paradasNaFila ?? 0;
  if (paradas > 0) {
    alertas.push({
      id: "sofia_fila_parada",
      metric: "paradas_na_fila",
      severity: "warning",
      message: `${paradas} resposta(s) da Sofia parada(s) na fila há mais de 17 min (o prazo é 15): a rotina brizu-fila-da-sofia não está rodando; a mensagem do cliente segue no Atendimento`,
      value: paradas,
      threshold: 0,
      direction: "spike",
    });
  }
  const semRegistro = estado?.enviadasSemRegistro24h ?? 0;
  if (semRegistro > 0) {
    alertas.push({
      id: "sofia_enviada_sem_registro",
      metric: "enviadas_sem_registro_24h",
      severity: "warning",
      message: `${semRegistro} mensagem(ns) da Sofia enviada(s) ao cliente nas últimas 24 h sem registro no Atendimento (o banco recusou a gravação): a equipe não as vê na conversa; veja o log do servidor`,
      value: semRegistro,
      threshold: 0,
      direction: "spike",
    });
  }
  const aRevisar = estado?.enviosARevisar24h ?? 0;
  if (aRevisar > 0) {
    alertas.push({
      id: "sofia_envio_a_revisar",
      metric: "envios_a_revisar_24h",
      severity: "warning",
      message: `${aRevisar} resposta(s) da Sofia com envio incerto nas últimas 24 h (a tentativa caiu ou perdeu a vez depois de reservar o envio, sem registro): não foram reenviadas; a conversa foi para a equipe conferir com o cliente`,
      value: aRevisar,
      threshold: 0,
      direction: "spike",
    });
  }
  const foraDaPolitica = prazosForaDaPolitica(estado);
  if (foraDaPolitica.length > 0) {
    alertas.push({
      id: "sofia_prazos_fora_da_politica",
      metric: "prazos_fora_da_politica",
      severity: "warning",
      message: `${foraDaPolitica.length} prazo(s) da limpeza da Sofia diferente(s) do que a Política de Privacidade promete (desligado ou com outro prazo): ${foraDaPolitica.join(", ")}`,
      value: foraDaPolitica.length,
      threshold: 0,
      direction: "spike",
    });
  }
  return alertas;
}

export type HealthEvaluationInput = {
  metrics?: Parameters<typeof evaluateConciergeAlerts>[0];
  /** decisões de lançamento; padrão: a tabela. `{}` = nenhuma decisão (nota de antes) */
  decisoes?: Decisoes;
  /** Estado lido do banco; ausente ou null = não lido (a limpeza aparece desligada). */
  limpeza?: EstadoDaLimpezaDaSofia | null;
  /** Relógio da avaliação (testes); padrão: agora. */
  agora?: Date;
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
    moduleState("dashboard", true, "exposed via /platform/sofia-qualidade"),
    moduleState("persistence", true, "sofia_quality_events"),
    // a limpeza pelo estado real da rotina no banco (R50), nunca fixa em ligado
    moduloDaLimpeza(input.limpeza, input.agora ?? new Date()),
  ];

  const alerts = [...evaluateConciergeAlerts(input.metrics ?? {}), ...alertasDaFila(input.limpeza)];
  // qualquer opção ligada fora da decisão de lançamento rebaixa a saúde, como um aviso
  const foraDaDecisao = opcoesLigadasForaDaDecisao(decisoes, (nome) => flagOn(nome));
  const critical = alerts.some((a) => a.severity === "critical");
  const warning = alerts.some((a) => a.severity === "warning") || foraDaDecisao.length > 0;

  // A nota não conta os módulos sempre ativos (sem flag): eles aparecem na lista,
  // mas ficam fora do numerador E do denominador. Contam as 4 flags, dashboard e
  // persistência (fixos em ligado) e a limpeza (pelo estado real da rotina, R50).
  // Flag desligada POR DECISÃO de lançamento conta como boa; flag ligada fora da
  // decisão rebaixa para WARNING. Sem a limpeza comprovada (dever de retenção), o
  // estado nunca é HEALTHY.
  const contados = modules.filter((m) => !m.sempreAtivo);
  // desligada por decisão conta como boa (a nota mede o que foge do combinado)
  const enabledCount = contados.filter((m) => m.enabled || m.porDecisao).length;
  const baseScore = contados.length ? Math.round((enabledCount / contados.length) * 100) : 100;
  const penalty = critical ? 30 : warning ? 15 : 0;
  const score = Math.max(0, Math.min(100, baseScore - penalty));

  const limpezaComprovada = modules.some((m) => m.key === "retention" && m.enabled);
  const status: HealthStatus = critical
    ? "CRITICAL"
    : warning || !limpezaComprovada || enabledCount < contados.length - 2
      ? "WARNING"
      : "HEALTHY";

  return {
    status,
    score,
    modules,
    alerts,
    opcoes_fora_da_decisao: foraDaDecisao,
    fila: {
      expiradas_por_idade_24h: input.limpeza ? input.limpeza.expiradasPorIdade24h : null,
      paradas_na_fila: input.limpeza ? input.limpeza.paradasNaFila : null,
      enviadas_sem_registro_24h: input.limpeza ? input.limpeza.enviadasSemRegistro24h : null,
      envios_a_revisar_24h: input.limpeza ? input.limpeza.enviosARevisar24h : null,
    },
    prazos_da_limpeza: prazosParaASaude(input.limpeza),
    evaluated_at: new Date().toISOString(),
  };
}
