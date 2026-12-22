import { afterEach, describe, expect, it, vi } from "vitest";

import { readdirSync, readFileSync } from "node:fs";

import {
  MODULOS_SEMPRE_ATIVOS,
  evaluateSofiaConciergeHealth,
  lerEstadoDaLimpezaDaSofia,
  limpezaDaSofiaFunciona,
  rotinaDaLimpezaParaProntidao,
  type EstadoDaLimpezaDaSofia,
} from "@/lib/sofia/sofia-concierge-health.server";
import { evaluateSofiaConciergeReadiness } from "@/lib/sofia/sofia-concierge-readiness.server";
import { isTurnCacheEnabled } from "@/lib/sofia/sofia-turn-cache.server";

/**
 * Os painéis de saúde e prontidão da Sofia mostram o estado REAL (decisão do
 * orquestrador, depois da A7): o cache de turno aparece pela mesma flag que o cache
 * lê (SOFIA_TURN_CACHE), e os módulos que rodam sem flag em /api/sofia/chat aparecem
 * ligados. Antes, o painel lia SOFIA_TURN_CACHE_ENABLED e outras 5 flags que nenhuma
 * funcionalidade usava, e mostrava como desligado o que estava rodando.
 */

afterEach(() => vi.unstubAllEnvs());

const SEMPRE_ATIVOS: readonly string[] = MODULOS_SEMPRE_ATIVOS;

/** Os 14 itens como a RPC devolve depois da 20261124002990 (todos ligados, R50 lote 4). */
const ITENS_OK = [
  ["action_recommendations", true, 180],
  ["audit_log", true, 180],
  ["confirmacoes", true, 30],
  ["customer_profiles", true, 365],
  ["fila_payload", true, 7],
  ["manager_snapshots", true, 365],
  ["opportunities", true, 180],
  ["quality_events", true, 90],
  ["relationship_health", true, 365],
  ["relationship_hint_events", true, 180],
  ["return_drift_snapshots", true, 365],
  ["return_predictions", true, 365],
  ["sofia_actions", true, 365],
  ["threads_equipe", true, 365],
].map(([item, ligado, dias]) => ({
  item: item as string,
  ligado: ligado as boolean,
  dias: dias as number,
}));

/** Relógio fixo das provas da limpeza. */
const AGORA = new Date("2026-12-17T12:00:00Z");

/** A limpeza agendada e bem-sucedida há 8 h e meia, como a RPC devolve depois da 20261124002960. */
const LIMPEZA_OK: EstadoDaLimpezaDaSofia = {
  limpezaAgendada: true,
  limpezaUltimoStatus: "succeeded",
  limpezaUltimaExecucao: "2026-12-17T03:30:05Z",
  limpezaAgendadaEm: "2026-12-10T15:00:00Z",
  limpezaFuso: "GMT",
  expiradasPorIdade24h: 0,
  paradasNaFila: 0,
  enviadasSemRegistro24h: 0,
  enviosARevisar24h: 0,
  prazos: [...ITENS_OK]
    .sort((a, b) => a.dias - b.dias || a.item.localeCompare(b.item))
    .map((i) => ({ ...i, ultimasLinhas: null, ultimaExecucaoEm: null })),
};

function moduloDoCache() {
  return evaluateSofiaConciergeHealth({ decisoes: {} }).modules.find((m) => m.key === "turn_cache");
}
function itemDoCache() {
  return evaluateSofiaConciergeReadiness({}, {}).items.find((i) => i.key === "turn_cache");
}

describe("painéis da Sofia: estado real do cache de turno", () => {
  it.each([
    ["true", true],
    [" true ", false],
    ["TRUE", false],
    ["1", false],
    ["false", false],
    ["", false],
  ])("SOFIA_TURN_CACHE=%j: painel e cache concordam (%s)", (valor, ligado) => {
    vi.stubEnv("SOFIA_TURN_CACHE", valor);
    expect(isTurnCacheEnabled()).toBe(ligado);
    expect(moduloDoCache()?.enabled).toBe(ligado);
    expect(itemDoCache()?.status).toBe(ligado ? "pass" : "warn");
  });

  it("a flag antiga SOFIA_TURN_CACHE_ENABLED não liga mais o painel (o cache nunca a leu)", () => {
    vi.stubEnv("SOFIA_TURN_CACHE", "");
    vi.stubEnv("SOFIA_TURN_CACHE_ENABLED", "true");
    expect(isTurnCacheEnabled()).toBe(false);
    expect(moduloDoCache()?.enabled).toBe(false);
  });
});

describe("painéis da Sofia: módulos sem flag aparecem ligados", () => {
  it("saúde: os módulos que rodam em todo chat estão ligados, sem depender de variável", () => {
    const modulos = evaluateSofiaConciergeHealth().modules;
    for (const chave of SEMPRE_ATIVOS) {
      const m = modulos.find((x) => x.key === chave);
      expect(m?.enabled, chave).toBe(true);
      expect(m?.note, chave).toMatch(/sem flag/);
      expect(m?.sempreAtivo, chave).toBe(true);
    }
  });

  it("prontidão: os mesmos módulos passam, com o motivo", () => {
    const itens = evaluateSofiaConciergeReadiness().items;
    for (const chave of SEMPRE_ATIVOS) {
      const i = itens.find((x) => x.key === chave);
      expect(i?.status, chave).toBe("pass");
      expect(i?.detail, chave).toMatch(/sem flag/);
    }
  });
});

describe("nota de saúde: só os itens configuráveis contam", () => {
  /**
   * Itens que contam (7): as 4 flags reais (decision hints, prompt guidance,
   * briefing, cache de turno), dashboard, persistência e a limpeza (pelo estado
   * real da rotina, R50). Os 5 sempre ativos ficam fora da conta. Sem alertas,
   * a nota é a fração ligada.
   */
  function configurar(ligadas: {
    decision: boolean;
    guidance: boolean;
    briefing: boolean;
    cache: boolean;
  }) {
    vi.stubEnv("SOFIA_DECISION_HINTS_ENABLED", ligadas.decision ? "true" : "");
    vi.stubEnv("SOFIA_PROMPT_GUIDANCE_ENABLED", ligadas.guidance ? "true" : "");
    vi.stubEnv("SOFIA_BRIEFING_ENABLED", ligadas.briefing ? "true" : "");
    vi.stubEnv("SOFIA_TURN_CACHE", ligadas.cache ? "true" : "");
  }

  it("tudo ligado: 100 e HEALTHY", () => {
    configurar({ decision: true, guidance: true, briefing: true, cache: true });
    const saude = evaluateSofiaConciergeHealth({ decisoes: {}, limpeza: LIMPEZA_OK, agora: AGORA });
    expect(saude.score).toBe(100);
    expect(saude.status).toBe("HEALTHY");
  });

  it("tudo desligado: o mínimo (dashboard, persistência e a limpeza) e WARNING", () => {
    configurar({ decision: false, guidance: false, briefing: false, cache: false });
    const saude = evaluateSofiaConciergeHealth({ decisoes: {}, limpeza: LIMPEZA_OK, agora: AGORA });
    expect(saude.score).toBe(Math.round((3 / 7) * 100));
    expect(saude.status).toBe("WARNING");
  });

  it("sem a limpeza (estado não lido), o piso cai para 2/7: ela não conta como ligada", () => {
    configurar({ decision: false, guidance: false, briefing: false, cache: false });
    // sem decisão registrada: a conta de antes, flag desligada não conta como boa
    expect(evaluateSofiaConciergeHealth({ decisoes: {} }).score).toBe(Math.round((2 / 7) * 100));
    configurar({ decision: true, guidance: true, briefing: true, cache: true });
    const saude = evaluateSofiaConciergeHealth({ decisoes: {} });
    expect(saude.score).toBe(Math.round((6 / 7) * 100));
    // com as 4 flags ligadas, a limpeza sem prova impede o HEALTHY
    expect(saude.status).toBe("WARNING");
  });

  it("com as 4 flags ligadas, qualquer limpeza sem prova deixa o estado em WARNING", () => {
    configurar({ decision: true, guidance: true, briefing: true, cache: true });
    for (const mudanca of [
      { limpezaAgendada: false },
      { limpezaUltimoStatus: "failed" },
      { limpezaUltimaExecucao: "2026-12-16T05:59:00Z" },
      { limpezaUltimoStatus: null, limpezaUltimaExecucao: null },
    ]) {
      const saude = evaluateSofiaConciergeHealth({
        limpeza: { ...LIMPEZA_OK, ...mudanca },
        agora: AGORA,
      });
      expect(saude.status, JSON.stringify(mudanca)).toBe("WARNING");
    }
  });

  it("intermediário: duas desligadas ainda é HEALTHY; três desligadas é WARNING", () => {
    configurar({ decision: true, guidance: true, briefing: false, cache: false });
    let saude = evaluateSofiaConciergeHealth({ decisoes: {}, limpeza: LIMPEZA_OK, agora: AGORA });
    expect(saude.score).toBe(Math.round((5 / 7) * 100));
    expect(saude.status).toBe("HEALTHY");

    configurar({ decision: true, guidance: false, briefing: false, cache: false });
    saude = evaluateSofiaConciergeHealth({ decisoes: {}, limpeza: LIMPEZA_OK, agora: AGORA });
    expect(saude.score).toBe(Math.round((4 / 7) * 100));
    expect(saude.status).toBe("WARNING");
  });

  it("os sempre ativos não mudam a nota (aparecem na lista, fora da conta)", () => {
    configurar({ decision: true, guidance: true, briefing: true, cache: true });
    const saude = evaluateSofiaConciergeHealth({ decisoes: {} });
    expect(saude.modules).toHaveLength(12);
    expect(saude.modules.filter((m) => m.sempreAtivo)).toHaveLength(5);
  });
});

describe("a lista dos sempre ativos é uma só e bate com o código", () => {
  it("saúde e prontidão marcam exatamente os mesmos módulos", () => {
    const naSaude = evaluateSofiaConciergeHealth()
      .modules.filter((m) => m.sempreAtivo)
      .map((m) => m.key)
      .sort();
    const naProntidao = evaluateSofiaConciergeReadiness()
      .items.filter((i) => i.sempreAtivo)
      .map((i) => i.key)
      .sort();
    expect(naSaude).toEqual([...MODULOS_SEMPRE_ATIVOS].sort());
    expect(naProntidao).toEqual([...MODULOS_SEMPRE_ATIVOS].sort());
  });

  it("o chat da Sofia carrega os módulos desses itens (o painel não inventa)", () => {
    // cada item sempre ativo -> o arquivo que o chat importa. O journey_engine é a
    // etapa da jornada calculada pelo próprio classificador de intenção.
    const arquivoDe: Record<(typeof MODULOS_SEMPRE_ATIVOS)[number], string> = {
      intent_engine: "sofia/sofia-intent-classifier.server",
      journey_engine: "sofia/sofia-intent-classifier.server",
      conversation_state: "sofia/sofia-conversation-state.server",
      hydration: "sofia/sofia-conversation-hydration.server",
      conversation_quality: "sofia/sofia-conversation-quality.server",
    };
    const chat = readFileSync("src/routes/api/sofia/chat.ts", "utf8");
    for (const chave of MODULOS_SEMPRE_ATIVOS) {
      expect(chat, chave).toContain(`import("@/lib/${arquivoDe[chave]}")`);
    }
    const classificador = readFileSync("src/lib/sofia/sofia-intent-classifier.server.ts", "utf8");
    expect(classificador).toContain("journey_stage");
  });
});

describe("limpeza e fila da Sofia: o painel mostra o estado real (R50)", () => {
  function limpeza(estado?: EstadoDaLimpezaDaSofia | null, agora: Date = AGORA) {
    return evaluateSofiaConciergeHealth({ limpeza: estado, agora }).modules.find(
      (m) => m.key === "retention",
    );
  }

  it("sem o estado lido do banco, a limpeza aparece desligada e não afirma rotina diária", () => {
    // teste de quebra: antes o módulo era fixo em ligado, "cleanup_sofia_quality_events daily"
    const m = limpeza();
    expect(m?.enabled).toBe(false);
    expect(m?.note).toMatch(/não lido/);
    expect(m?.note).not.toMatch(/daily|diária/);
    expect(limpeza(null)?.enabled).toBe(false);
    expect(evaluateSofiaConciergeHealth().fila).toEqual({
      expiradas_por_idade_24h: null,
      paradas_na_fila: null,
      enviadas_sem_registro_24h: null,
      envios_a_revisar_24h: null,
    });
  });

  it("agendada e bem-sucedida nas últimas 30 h: ligada, com a rotina e a execução", () => {
    const m = limpeza(LIMPEZA_OK);
    expect(m?.enabled).toBe(true);
    expect(m?.note).toContain("brizu-limpeza-sofia");
    expect(m?.note).toContain("2026-12-17T03:30:05Z");
    // o horário é dito no fuso real do pg_cron, sem supor UTC
    expect(m?.note).toContain("fuso do pg_cron: GMT");
    expect(limpeza({ ...LIMPEZA_OK, limpezaFuso: null })?.note).toContain(
      "fuso do pg_cron não lido",
    );
    expect(limpezaDaSofiaFunciona(LIMPEZA_OK, AGORA)).toBe(true);
  });

  it("sem prova de execução bem-sucedida recente: desligada, com o motivo", () => {
    const casos: Array<[Partial<EstadoDaLimpezaDaSofia>, RegExp]> = [
      [{ limpezaAgendada: false }, /não agendada/],
      [{ limpezaUltimoStatus: "failed" }, /falhou/],
      [
        { limpezaUltimoStatus: null, limpezaUltimaExecucao: null, limpezaAgendadaEm: null },
        /sem data de agendamento registrada e nunca concluiu/,
      ],
      [
        {
          limpezaUltimoStatus: null,
          limpezaUltimaExecucao: null,
          limpezaAgendadaEm: "2026-12-17T09:00:00Z",
        },
        /ainda sem execução concluída/,
      ],
      [{ limpezaUltimoStatus: null, limpezaUltimaExecucao: null }, /nunca concluiu/],
      [{ limpezaUltimoStatus: "running" }, /sem sucesso confirmado \(running\)/],
      [{ limpezaUltimaExecucao: "2026-12-16T05:59:00Z" }, /últimas 30 h/],
      [{ limpezaUltimaExecucao: null }, /últimas 30 h/],
      [{ limpezaUltimaExecucao: "data ruim" }, /últimas 30 h/],
      [{ limpezaUltimaExecucao: "2026-12-17T12:06:00Z" }, /data no futuro/],
    ];
    for (const [mudanca, motivo] of casos) {
      const estado = { ...LIMPEZA_OK, ...mudanca };
      const m = limpeza(estado);
      expect(m?.enabled, JSON.stringify(mudanca)).toBe(false);
      expect(m?.note, JSON.stringify(mudanca)).toMatch(motivo);
      expect(limpezaDaSofiaFunciona(estado, AGORA), JSON.stringify(mudanca)).toBe(false);
    }
    // até 5 min no futuro é folga de relógio e vale
    expect(limpeza({ ...LIMPEZA_OK, limpezaUltimaExecucao: "2026-12-17T12:04:00Z" })?.enabled).toBe(
      true,
    );
    // 29 h depois da execução ainda vale; o limite é de 30 h
    expect(limpeza(LIMPEZA_OK, new Date("2026-12-18T08:30:00Z"))?.enabled).toBe(true);
    expect(limpezaDaSofiaFunciona(null)).toBe(false);
  });

  it("expiradas por idade e paradas na fila aparecem com a contagem e um alerta cada", () => {
    const saude = evaluateSofiaConciergeHealth({
      limpeza: { ...LIMPEZA_OK, expiradasPorIdade24h: 3, paradasNaFila: 2 },
      agora: AGORA,
    });
    expect(saude.fila).toEqual({
      expiradas_por_idade_24h: 3,
      paradas_na_fila: 2,
      enviadas_sem_registro_24h: 0,
      envios_a_revisar_24h: 0,
    });
    const expirada = saude.alerts.find((a) => a.id === "sofia_fila_expirada_por_idade");
    expect(expirada?.value).toBe(3);
    expect(expirada?.severity).toBe("warning");
    expect(expirada?.message).toMatch(/Atendimento/);
    const parada = saude.alerts.find((a) => a.id === "sofia_fila_parada");
    expect(parada?.value).toBe(2);
    expect(parada?.message).toMatch(/brizu-fila-da-sofia/);
    expect(saude.status).toBe("WARNING");

    const limpa = evaluateSofiaConciergeHealth({ limpeza: LIMPEZA_OK, agora: AGORA });
    expect(limpa.fila).toEqual({
      expiradas_por_idade_24h: 0,
      paradas_na_fila: 0,
      enviadas_sem_registro_24h: 0,
      envios_a_revisar_24h: 0,
    });
    expect(limpa.alerts.some((a) => a.id.startsWith("sofia_fila_"))).toBe(false);
    expect(limpa.alerts.some((a) => a.id === "sofia_enviada_sem_registro")).toBe(false);
  });

  it("mensagem enviada sem registro no Atendimento aparece com a contagem e um alerta", () => {
    // teste de quebra: antes a falha do insert depois do envio era ignorada
    const saude = evaluateSofiaConciergeHealth({
      limpeza: { ...LIMPEZA_OK, enviadasSemRegistro24h: 4 },
      agora: AGORA,
    });
    expect(saude.fila.enviadas_sem_registro_24h).toBe(4);
    const alerta = saude.alerts.find((a) => a.id === "sofia_enviada_sem_registro");
    expect(alerta?.value).toBe(4);
    expect(alerta?.severity).toBe("warning");
    expect(alerta?.message).toMatch(/sem registro no Atendimento/);
    expect(saude.status).toBe("WARNING");
  });

  it("resposta de envio incerto (a revisar) aparece com a contagem e um alerta", () => {
    // teste de quebra: antes a resposta reservada sem registro era reenviada
    const saude = evaluateSofiaConciergeHealth({
      limpeza: { ...LIMPEZA_OK, enviosARevisar24h: 2 },
      agora: AGORA,
    });
    expect(saude.fila.envios_a_revisar_24h).toBe(2);
    const alerta = saude.alerts.find((a) => a.id === "sofia_envio_a_revisar");
    expect(alerta?.value).toBe(2);
    expect(alerta?.severity).toBe("warning");
    expect(alerta?.message).toMatch(/não foram reenviadas/);
    expect(saude.status).toBe("WARNING");
    const limpa = evaluateSofiaConciergeHealth({ limpeza: LIMPEZA_OK, agora: AGORA });
    expect(limpa.alerts.some((a) => a.id === "sofia_envio_a_revisar")).toBe(false);
  });

  it("mostra os 14 prazos da limpeza com o nome de cada item (R50 lote 4)", () => {
    const saude = evaluateSofiaConciergeHealth({ limpeza: LIMPEZA_OK, agora: AGORA });
    expect(saude.prazos_da_limpeza).toHaveLength(14);
    expect(saude.prazos_da_limpeza?.[0]).toEqual({
      item: "fila_payload",
      nome: "Cópia da mensagem na fila",
      dias: 7,
      ligado: true,
      ultimasLinhas: null,
      ultimaExecucaoEm: null,
    });
    expect(saude.prazos_da_limpeza?.every((p) => p.ligado && p.nome !== p.item)).toBe(true);
    expect(saude.alerts.some((a) => a.id === "sofia_prazos_fora_da_politica")).toBe(false);
    expect(evaluateSofiaConciergeHealth({ agora: AGORA }).prazos_da_limpeza).toBeNull();
  });

  it("lê da RPC as linhas que cada item tratou na última execução (20261124002990)", () => {
    const bruto = {
      limpeza_agendada: true,
      limpeza_ultimo_status: "succeeded",
      limpeza_ultima_execucao: "2026-12-17T03:30:05Z",
      limpeza_agendada_em: "2026-12-10T15:00:00Z",
      limpeza_fuso: "GMT",
      itens: ITENS_OK.map((i) =>
        i.item === "audit_log"
          ? { ...i, ultimas_linhas: 42, ultima_execucao_em: "2026-12-17T03:30:04Z" }
          : i.item === "quality_events"
            ? { ...i, ultimas_linhas: "7", ultima_execucao_em: 5 }
            : { ...i, ultimas_linhas: null, ultima_execucao_em: null },
      ),
      expiradas_por_idade_24h: 0,
      paradas_na_fila: 0,
      enviadas_sem_registro_24h: 0,
      envios_a_revisar_24h: 0,
    };
    const prazos = lerEstadoDaLimpezaDaSofia(bruto)!.prazos;
    expect(prazos.find((p) => p.item === "audit_log")).toMatchObject({
      ultimasLinhas: 42,
      ultimaExecucaoEm: "2026-12-17T03:30:04Z",
    });
    // fora do formato vira "ainda não rodou", sem derrubar a leitura
    expect(prazos.find((p) => p.item === "quality_events")).toMatchObject({
      ultimasLinhas: null,
      ultimaExecucaoEm: null,
    });
    const saude = evaluateSofiaConciergeHealth({
      limpeza: lerEstadoDaLimpezaDaSofia(bruto),
      agora: AGORA,
    });
    expect(saude.prazos_da_limpeza?.find((p) => p.item === "audit_log")?.ultimasLinhas).toBe(42);
  });

  it("prazo do banco diferente do que a política promete vira alerta (desligado ou outro prazo)", () => {
    const comoNa2960 = LIMPEZA_OK.prazos.map((i) =>
      i.item === "fila_payload" || i.item === "confirmacoes"
        ? i
        : { ...i, ligado: false, dias: i.item === "audit_log" ? 90 : i.dias },
    );
    const saude = evaluateSofiaConciergeHealth({
      limpeza: { ...LIMPEZA_OK, prazos: comoNa2960 },
      agora: AGORA,
    });
    const alerta = saude.alerts.find((a) => a.id === "sofia_prazos_fora_da_politica");
    expect(alerta?.value).toBe(12);
    expect(saude.status).toBe("WARNING");
    expect(saude.prazos_da_limpeza?.find((p) => p.item === "audit_log")).toMatchObject({
      ligado: false,
      dias: 90,
    });
    const umPrazo = evaluateSofiaConciergeHealth({
      limpeza: {
        ...LIMPEZA_OK,
        prazos: LIMPEZA_OK.prazos.map((i) => (i.item === "audit_log" ? { ...i, dias: 90 } : i)),
      },
      agora: AGORA,
    });
    expect(umPrazo.alerts.find((a) => a.id === "sofia_prazos_fora_da_politica")?.message).toMatch(
      /audit_log/,
    );
  });

  it("lê a resposta da RPC e recusa formato inesperado (vira estado não lido)", () => {
    const bruto = {
      limpeza_agendada: true,
      limpeza_ultimo_status: "succeeded",
      limpeza_ultima_execucao: "2026-12-17T03:30:05Z",
      limpeza_agendada_em: "2026-12-10T15:00:00Z",
      limpeza_fuso: "GMT",
      itens: ITENS_OK,
      expiradas_por_idade_24h: 2,
      paradas_na_fila: 0,
      enviadas_sem_registro_24h: 0,
      envios_a_revisar_24h: 0,
    };
    expect(lerEstadoDaLimpezaDaSofia(bruto)).toEqual({ ...LIMPEZA_OK, expiradasPorIdade24h: 2 });
    expect(
      lerEstadoDaLimpezaDaSofia({
        ...bruto,
        limpeza_ultimo_status: null,
        limpeza_ultima_execucao: null,
      }),
    ).toMatchObject({ limpezaUltimoStatus: null, limpezaUltimaExecucao: null });
    for (const ruim of [
      null,
      "x",
      [],
      { ...bruto, limpeza_agendada: "true" },
      { ...bruto, expiradas_por_idade_24h: "2" },
      { ...bruto, expiradas_por_idade_24h: -1 },
      { ...bruto, expiradas_por_idade_24h: 1.5 },
      { ...bruto, paradas_na_fila: undefined },
      { ...bruto, paradas_na_fila: -3 },
      { ...bruto, enviadas_sem_registro_24h: undefined },
      { ...bruto, enviadas_sem_registro_24h: "1" },
      { ...bruto, envios_a_revisar_24h: undefined },
      { ...bruto, envios_a_revisar_24h: -1 },
      { ...bruto, limpeza_ultimo_status: 1 },
      { ...bruto, limpeza_agendada_em: undefined },
      { ...bruto, limpeza_fuso: undefined },
      // prazos incompletos ou divergentes: não lido, nunca "funciona"
      { ...bruto, itens: undefined },
      { ...bruto, itens: [] },
      { ...bruto, itens: ITENS_OK.slice(1) },
      { ...bruto, itens: [...ITENS_OK.slice(1), ITENS_OK[1]] },
      {
        ...bruto,
        itens: ITENS_OK.map((i) => (i.item === "fila_payload" ? { ...i, ligado: false } : i)),
      },
      {
        ...bruto,
        itens: ITENS_OK.map((i) => (i.item === "confirmacoes" ? { ...i, ligado: false } : i)),
      },
      { ...bruto, itens: ITENS_OK.map((i) => (i.item === "audit_log" ? { ...i, dias: 0 } : i)) },
      {
        ...bruto,
        itens: ITENS_OK.map((i) => (i.item === "audit_log" ? { ...i, ligado: "t" } : i)),
      },
      { limpeza_agendada: true },
    ]) {
      expect(lerEstadoDaLimpezaDaSofia(ruim), JSON.stringify(ruim)).toBeNull();
    }
  });

  it("prontidão: só fica pronta com a limpeza comprovada; falha e estado não lido tiram o pronta", () => {
    const prontidao = (cron_ok?: boolean) => evaluateSofiaConciergeReadiness({ cron_ok });
    const item = (cron_ok?: boolean) => prontidao(cron_ok).items.find((i) => i.key === "cron");
    expect(item(true)?.status).toBe("pass");
    expect(prontidao(true).ready).toBe(true);
    expect(item(false)?.status).toBe("fail");
    expect(prontidao(false).ready).toBe(false);
    expect(item()?.status).toBe("unknown");
    expect(prontidao().ready).toBe(false);
    expect(item()?.label).toContain("brizu-limpeza-sofia");
  });
});

describe("prontidão pela situação da limpeza (R50)", () => {
  it("sem execução ainda ou não lida = em espera; falha, antiga ou desagendada = falha", () => {
    expect(rotinaDaLimpezaParaProntidao(LIMPEZA_OK, AGORA)).toBe(true);
    expect(rotinaDaLimpezaParaProntidao(null, AGORA)).toBeUndefined();
    const semExecucao = { ...LIMPEZA_OK, limpezaUltimoStatus: null, limpezaUltimaExecucao: null };
    // agendada há 3 h: em espera
    expect(
      rotinaDaLimpezaParaProntidao(
        { ...semExecucao, limpezaAgendadaEm: "2026-12-17T09:00:00Z" },
        AGORA,
      ),
    ).toBeUndefined();
    for (const mudanca of [
      // agendada há 7 dias e nunca rodou: falha, não espera
      { limpezaUltimoStatus: null, limpezaUltimaExecucao: null },
      // sem a data do agendamento: falha fechada
      { limpezaUltimoStatus: null, limpezaUltimaExecucao: null, limpezaAgendadaEm: null },
      // execução com data no futuro não é prova
      { limpezaUltimaExecucao: "2026-12-18T12:00:00Z" },
      { limpezaAgendada: false },
      { limpezaUltimoStatus: "failed" },
      { limpezaUltimaExecucao: "2026-12-16T05:59:00Z" },
    ]) {
      expect(
        rotinaDaLimpezaParaProntidao({ ...LIMPEZA_OK, ...mudanca }, AGORA),
        JSON.stringify(mudanca),
      ).toBe(false);
    }
  });
});

describe("rollback da 20261124002960: o claim devolvido é o de antes", () => {
  it("o corpo do claim no rollback é igual ao do schema inicial (a única definição anterior)", () => {
    const corpo = (texto: string) => {
      const inicio = texto.indexOf("FUNCTION public.claim_sofia_dispatch_outbox");
      return texto.slice(inicio, texto.indexOf("$$;", inicio));
    };
    const inicial = readFileSync(
      "supabase/migrations/20261124000000_brizu_schema_inicial.sql",
      "utf8",
    );
    const rollback = readFileSync(
      "docs/deploy/rollback/20261124002960-desfaz-idade-e-limpeza-da-sofia.sql",
      "utf8",
    );
    expect(corpo(inicial).length).toBeGreaterThan(1000);
    expect(corpo(rollback)).toBe(corpo(inicial));
    // nenhuma outra migração antes da 2960 redefine o claim
    const outras = readdirSync("supabase/migrations").filter(
      (f) =>
        f < "20261124002960" &&
        f !== "20261124000000_brizu_schema_inicial.sql" &&
        readFileSync(`supabase/migrations/${f}`, "utf8").includes(
          "FUNCTION public.claim_sofia_dispatch_outbox",
        ),
    );
    expect(outras).toEqual([]);
  });
});

describe("índices da 20261124002960: o passo CONCURRENTLY do deploy é o mesmo da migração", () => {
  it("mesmos nomes e definições, só com CONCURRENTLY, e sem transação", () => {
    const definicoes = (texto: string, prefixo: string) =>
      [
        ...texto.matchAll(new RegExp(`${prefixo} (\\w+)\\n  ON ([^\\n]+)\\n  WHERE ([^;]+);`, "g")),
      ].map((m) => `${m[1]}|${m[2]}|${m[3]}`);
    const migracao = readFileSync(
      "supabase/migrations/20261124002960_brizu_idade_e_limpeza_da_sofia.sql",
      "utf8",
    );
    const passo = readFileSync(
      "docs/deploy/pre-voo-indices-20261124002960-concurrently.sql",
      "utf8",
    );
    const daMigracao = definicoes(migracao, "CREATE INDEX IF NOT EXISTS");
    expect(daMigracao).toHaveLength(4);
    expect(definicoes(passo, "CREATE INDEX CONCURRENTLY IF NOT EXISTS")).toEqual(daMigracao);
    expect(passo).not.toMatch(/^\s*(BEGIN|COMMIT)\s*;/im);
  });
});

describe("índice da 20261124002970: o passo CONCURRENTLY do deploy é o mesmo da migração", () => {
  it("mesmo nome e definição, só com CONCURRENTLY, e sem transação", () => {
    const definicoes = (texto: string, prefixo: string) =>
      [
        ...texto.matchAll(new RegExp(`${prefixo} (\\w+)\\n  ON ([^\\n]+)\\n  WHERE ([^;]+);`, "g")),
      ].map((m) => `${m[1]}|${m[2]}|${m[3]}`);
    const migracao = readFileSync(
      "supabase/migrations/20261124002970_brizu_reserva_do_envio_da_sofia.sql",
      "utf8",
    );
    const passo = readFileSync(
      "docs/deploy/pre-voo-indices-20261124002970-concurrently.sql",
      "utf8",
    );
    const daMigracao = definicoes(migracao, "CREATE INDEX IF NOT EXISTS");
    expect(daMigracao).toEqual([
      "integration_logs_sofia_a_revisar_idx|public.integration_logs (created_at)|provider = 'sofia' AND event = 'envio_a_revisar'",
    ]);
    expect(definicoes(passo, "CREATE INDEX CONCURRENTLY IF NOT EXISTS")).toEqual(daMigracao);
    expect(passo).not.toMatch(/^\s*(BEGIN|COMMIT)\s*;/im);
    // a contagem da saúde filtra exatamente o predicado do índice
    expect(migracao).toMatch(/l\.provider = 'sofia'\s+AND l\.event = 'envio_a_revisar'/);
  });
});
