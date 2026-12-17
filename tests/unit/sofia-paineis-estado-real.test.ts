import { afterEach, describe, expect, it, vi } from "vitest";

import { readFileSync } from "node:fs";

import {
  MODULOS_SEMPRE_ATIVOS,
  evaluateSofiaConciergeHealth,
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
   * briefing, cache de turno) e dashboard, persistência e retenção. Os 5 sempre
   * ativos ficam fora da conta. Sem alertas, a nota é a fração ligada.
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
    const saude = evaluateSofiaConciergeHealth({ decisoes: {} });
    expect(saude.score).toBe(100);
    expect(saude.status).toBe("HEALTHY");
  });

  it("tudo desligado: o mínimo (só dashboard, persistência e retenção) e WARNING", () => {
    configurar({ decision: false, guidance: false, briefing: false, cache: false });
    const saude = evaluateSofiaConciergeHealth({ decisoes: {} });
    expect(saude.score).toBe(Math.round((3 / 7) * 100));
    expect(saude.status).toBe("WARNING");
  });

  it("intermediário: duas desligadas ainda é HEALTHY; três desligadas é WARNING", () => {
    configurar({ decision: true, guidance: true, briefing: false, cache: false });
    let saude = evaluateSofiaConciergeHealth({ decisoes: {} });
    expect(saude.score).toBe(Math.round((5 / 7) * 100));
    expect(saude.status).toBe("HEALTHY");

    configurar({ decision: true, guidance: false, briefing: false, cache: false });
    saude = evaluateSofiaConciergeHealth({ decisoes: {} });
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
