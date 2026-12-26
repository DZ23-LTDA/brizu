import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// A tabela das ações por situação (src/lib/agenda/acoes-da-situacao.ts) é a ÚNICA fonte: quem
// codifica de novo "o que se pode fazer em cada situação" num componente de ação volta ao tempo
// em que o detalhe, o Quadro e o Hoje discordavam. Este teste olha o texto dos componentes.

const ler = (caminho: string) => readFileSync(caminho, "utf8");

/** O trecho de uma função (da linha `function Nome(` até a próxima função de nível zero). */
function funcao(fonte: string, nome: string): string {
  const inicio = fonte.indexOf(`function ${nome}(`);
  expect(inicio, `a função ${nome} existe`).toBeGreaterThanOrEqual(0);
  // até a próxima função de nível zero (com ou sem export/async)
  const proxima = /\n(?:export )?(?:async )?function /g;
  proxima.lastIndex = inicio + 1;
  const fim = proxima.exec(fonte)?.index;
  return fonte.slice(inicio, fim);
}

const agenda = ler("src/routes/_authenticated/admin/agenda.tsx");
const hoje = ler("src/routes/_authenticated/admin/hoje.tsx");
const profissional = ler("src/routes/_authenticated/professional.agenda.tsx");
const acoes = ler("src/components/agenda/acoes-do-atendimento.tsx");

const COMPONENTES_DE_ACAO: Array<[string, string]> = [
  ["ApptCard (detalhe da Agenda)", funcao(agenda, "ApptCard")],
  ["KanbanView (Por situação)", funcao(agenda, "KanbanView")],
  ["ApptOperationalCard (Hoje)", funcao(hoje, "ApptOperationalCard")],
  ["ProAgenda (Minha agenda do profissional)", funcao(profissional, "ProAgenda")],
  ["AcoesDoAtendimento", acoes],
];

describe("a regra de situação mora só na tabela", () => {
  it.each(COMPONENTES_DE_ACAO)(
    "%s não decide por situação nem nomeia a ação de falta",
    (_nome, trecho) => {
      // comparar situação: a tabela decide
      expect(trecho).not.toMatch(/\bstatus\s*[!=]==/);
      expect(trecho).not.toMatch(/\bemAberto\(/);
      // o rótulo "Marcar falta" é de um lugar só (o componente das ações)
      if (trecho !== acoes) expect(trecho).not.toContain("Marcar falta");
    },
  );

  it("o componente das ações só pergunta à tabela (nenhum nome de situação escrito nele)", () => {
    expect(acoes).toContain("acoesDaSituacao(");
    for (const situacao of [
      "pending",
      "confirmed",
      "arrived",
      "completed",
      "canceled",
      "no_show",
    ]) {
      expect(acoes, `situação ${situacao}`).not.toContain(`"${situacao}"`);
    }
  });

  it("o detalhe, o Quadro, o Hoje e a agenda do profissional usam o componente das ações", () => {
    expect(funcao(agenda, "ApptCard")).toContain("<AcoesDoAtendimento");
    expect(funcao(agenda, "KanbanView")).toContain("<AcoesDoAtendimento");
    expect(funcao(hoje, "ApptOperationalCard")).toContain("<AcoesDoAtendimento");
    expect(funcao(profissional, "ProAgenda")).toContain("<AcoesDoAtendimento");
  });
});
