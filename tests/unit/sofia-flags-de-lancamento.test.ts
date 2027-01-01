import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  evaluateSofiaConciergeHealth,
  type EstadoDaLimpezaDaSofia,
} from "@/lib/sofia/sofia-concierge-health.server";
import { evaluateSofiaConciergeReadiness } from "@/lib/sofia/sofia-concierge-readiness.server";
import { PRAZOS_DA_SOFIA } from "@/lib/lgpd/prazos-da-sofia";
import { DECISAO_DE_LANCAMENTO, FLAGS_DA_SOFIA } from "@/lib/sofia/sofia-flags-de-lancamento";

/**
 * I1/F1: as opções (flags) da Sofia no lançamento são uma DECISÃO escrita num lugar
 * só. Nenhuma fica ligada; "desligada por decisão" é estado bom na prontidão e na
 * saúde; ligada fora da decisão chama atenção (persistir perfil de cliente precisa
 * de base legal). O .env.example, o roteiro de deploy e a tabela não podem divergir.
 */

const lerArquivo = (caminho: string) => readFileSync(caminho, "utf8");

/** as opções booleanas do .env.example (true/false), em qualquer seção */
function flagsDoEnvExample(): string[] {
  return [...lerArquivo(".env.example").matchAll(/^(SOFIA_[A-Z_]+)=(?:true|false)$/gm)]
    .map((m) => m[1] ?? "")
    .sort();
}

/** a tabela 5.1 do roteiro: nome → [valor de lançamento, "se ligada"] */
function tabelaDoRoteiro(): Map<string, [string, string]> {
  const mapa = new Map<string, [string, string]>();
  for (const l of lerArquivo("docs/deploy/roteiro-de-deploy.md").split("\n")) {
    const m = /^\| `(SOFIA_[A-Z_]+)` *\|.*\| *([^|]+?) *\| *([^|]+?) *\|$/.exec(l);
    if (m) mapa.set(m[1] ?? "", [m[2] ?? "", m[3] ?? ""]);
  }
  return mapa;
}

// o ambiente real não pode mexer no resultado: todas as opções começam desligadas
beforeEach(() => {
  for (const f of FLAGS_DA_SOFIA) vi.stubEnv(f.nome, "false");
});
afterEach(() => vi.unstubAllEnvs());

describe("tabela de opções da Sofia no lançamento", () => {
  it("cobre exatamente as opções do .env.example, todas desligadas no lançamento", () => {
    expect(FLAGS_DA_SOFIA.map((f) => f.nome).sort()).toEqual(flagsDoEnvExample());
    for (const f of FLAGS_DA_SOFIA) {
      expect(f.lancamento, f.nome).toBe(false);
      expect(f.liga.length, f.nome).toBeGreaterThan(10);
    }
  });

  it("o roteiro lista exatamente as mesmas opções, com o valor e o 'se ligada' da tabela", () => {
    const doRoteiro = tabelaDoRoteiro();
    expect([...doRoteiro.keys()].sort()).toEqual(FLAGS_DA_SOFIA.map((f) => f.nome).sort());
    for (const f of FLAGS_DA_SOFIA) {
      expect(doRoteiro.get(f.nome), f.nome).toEqual([
        "desligada",
        f.emHomologacao ? "só em homologação" : "**evitar**",
      ]);
    }
  });
});

describe("prontidão: desligada por decisão é ok", () => {
  it("sem nenhuma opção ligada, nenhum item de opção chama atenção", () => {
    const itens = evaluateSofiaConciergeReadiness().items;
    for (const chave of [
      "decision_hints",
      "prompt_guidance",
      "briefing",
      "turn_cache",
      "trace_mode",
    ]) {
      const i = itens.find((x) => x.key === chave);
      expect(i?.status, chave).toBe("pass");
      expect(i?.detail, chave).toMatch(/por decisão/);
    }
    expect(itens.find((x) => x.key === "flags_de_lancamento")?.status).toBe("pass");
  });

  it.each(FLAGS_DA_SOFIA.map((f) => f.nome))(
    "%s ligada fora da decisão avisa, só com o nome",
    (nome) => {
      vi.stubEnv(nome, "true");
      const i = evaluateSofiaConciergeReadiness().items.find(
        (x) => x.key === "flags_de_lancamento",
      );
      expect(i?.status).toBe("warn");
      expect(i?.detail).toContain(nome);
    },
  );

  it("o diagnóstico ligado é dito 'só para homologação'; as demais, 'fora da decisão'", () => {
    vi.stubEnv("SOFIA_TRACE_MODE", "true");
    vi.stubEnv("SOFIA_CUSTOMER_PROFILE_PERSISTENCE_ENABLED", "true");
    const i = evaluateSofiaConciergeReadiness().items.find((x) => x.key === "flags_de_lancamento");
    expect(i?.detail).toContain(
      "fora da decisão de lançamento: SOFIA_CUSTOMER_PROFILE_PERSISTENCE_ENABLED",
    );
    expect(i?.detail).toContain("ligadas só para homologação: SOFIA_TRACE_MODE");
  });

  it("sem decisão registrada, a opção ligada não é acusada e o texto diz isso", () => {
    vi.stubEnv("SOFIA_CENTRAL_ADAPTER_ENABLED", "true");
    const i = evaluateSofiaConciergeReadiness({}, {}).items.find(
      (x) => x.key === "flags_de_lancamento",
    );
    expect(i?.status).toBe("pass");
    expect(i?.detail).toMatch(/sem decisão/);
  });

  it("sem decisão registrada, o comportamento de antes vale (desligada = aviso)", () => {
    const i = evaluateSofiaConciergeReadiness({}, {}).items.find((x) => x.key === "turn_cache");
    expect(i?.status).toBe("warn");
  });
});

/** A limpeza da Sofia comprovada (R50): sem ela a saúde nunca é HEALTHY. */
const AGORA = new Date("2026-12-17T12:00:00Z");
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
  // os 14 prazos ligados, como a 20261124002990 deixa (R50 lote 4)
  prazos: PRAZOS_DA_SOFIA.map(({ item, dias }) => ({
    item,
    ligado: true,
    dias,
    ultimasLinhas: null,
    ultimaExecucaoEm: null,
  })),
};

describe("saúde: desligada por decisão não derruba a nota", () => {
  it("lançamento com tudo desligado: 100 e HEALTHY, com o motivo no módulo", () => {
    const saude = evaluateSofiaConciergeHealth({ limpeza: LIMPEZA_OK, agora: AGORA });
    expect(saude.score).toBe(100);
    expect(saude.status).toBe("HEALTHY");
    expect(saude.modules.find((m) => m.key === "turn_cache")?.note).toMatch(/por decisão/);
  });

  it("sem decisão registrada, a nota de antes vale", () => {
    const saude = evaluateSofiaConciergeHealth({
      decisoes: {},
      limpeza: LIMPEZA_OK,
      agora: AGORA,
    });
    expect(saude.score).toBe(Math.round((3 / 7) * 100));
    expect(saude.status).toBe("WARNING");
  });

  it.each(FLAGS_DA_SOFIA.map((f) => f.nome))(
    "%s ligada rebaixa a saúde para WARNING e aparece pelo nome",
    (nome) => {
      vi.stubEnv(nome, "true");
      const saude = evaluateSofiaConciergeHealth({ limpeza: LIMPEZA_OK, agora: AGORA });
      expect(saude.status).toBe("WARNING");
      expect(saude.score).toBeLessThan(100);
      expect(saude.opcoes_fora_da_decisao).toEqual([nome]);
    },
  );

  it("a decisão de lançamento é a tabela", () => {
    expect(Object.keys(DECISAO_DE_LANCAMENTO).sort()).toEqual(
      FLAGS_DA_SOFIA.map((f) => f.nome).sort(),
    );
  });
});
