/**
 * Política de cancelamento do estabelecimento como o CLIENTE a vê antes de agendar.
 *
 * Os números vêm de `barber_cancellation_policies` (a mesma tabela que decide a
 * taxa na hora de cancelar) e a leitura pública fica em
 * politica-publica.functions.ts. Aqui só ficam o formato e o texto, sem rede,
 * para a tela, o servidor e os testes usarem a mesma regra.
 *
 * Regra do banco (politica_de_cancelamento_do_agendamento), em horas de
 * antecedência `h`:
 *   h >= janela gratuita              → sem taxa
 *   janela parcial <= h < gratuita    → percentual parcial
 *   h < janela parcial                → percentual de falta
 * A falta sem aviso paga o mesmo percentual de falta. O teste de paridade
 * (tests/unit/politica-publica-paridade.test.ts e tests/sql/politica-publica-paridade.sql)
 * prova que este texto não diverge do que o cancelamento cobra.
 *
 * Do sinal só se diz que a devolução se combina com o estabelecimento: o banco
 * não guarda se o sinal volta, e a tela não afirma devolução nem retenção.
 */
import { z } from "zod";

/** Slug aceito pela leitura pública (a mesma regra das rotas da loja). */
export const slugDaPolitica = z
  .string()
  .trim()
  .min(1)
  .max(160)
  .regex(/^[a-z0-9-]+$/);

export type PoliticaPublica = {
  janelaGratuitaHoras: number;
  janelaParcialHoras: number;
  percentualParcial: number;
  percentualFalta: number;
};

/** O que a leitura pública devolve: os quatro números e se o estabelecimento pede sinal. */
export type RespostaDaPolitica = { politica: PoliticaPublica | null; pedeSinal: boolean };

/** A mesma resposta para tudo o que não se mostra (nada que revele se o estabelecimento existe). */
export const RESPOSTA_VAZIA: RespostaDaPolitica = { politica: null, pedeSinal: false };

/** As colunas lidas: a fonte única dos quatro números. */
export const COLUNAS_DA_POLITICA =
  "free_window_hours, partial_window_hours, partial_percent, no_show_percent, enabled";

export type LinhaDaPolitica = {
  free_window_hours: number | null;
  partial_window_hours: number | null;
  partial_percent: number | null;
  no_show_percent: number | null;
  enabled: boolean | null;
};

/** Linha da tabela → os quatro números; política desligada ou ausente = null. */
export function politicaDaLinha(linha: LinhaDaPolitica | null | undefined): PoliticaPublica | null {
  if (!linha || linha.enabled !== true) return null;
  return {
    janelaGratuitaHoras: Number(linha.free_window_hours ?? 0),
    janelaParcialHoras: Number(linha.partial_window_hours ?? 0),
    percentualParcial: Number(linha.partial_percent ?? 0),
    percentualFalta: Number(linha.no_show_percent ?? 0),
  };
}

/** O percentual que o cancelamento cobra com `h` horas de antecedência (transcrição da função do banco). */
export function percentualDoCancelamento(p: PoliticaPublica, h: number): number {
  if (h >= p.janelaGratuitaHoras) return 0;
  if (h >= p.janelaParcialHoras) return p.percentualParcial;
  return p.percentualFalta;
}

export const LINHA_DO_SINAL = "Sobre o sinal pago, combine a devolução com o estabelecimento.";

/** "1 hora", "2 horas"; em dias quando é múltiplo de 24: "1 dia", "2 dias". */
export function duracaoPorExtenso(horas: number): string {
  if (horas >= 24 && horas % 24 === 0) {
    const d = horas / 24;
    return d === 1 ? "1 dia" : `${d} dias`;
  }
  return horas === 1 ? "1 hora" : `${horas} horas`;
}

/** 100% é "o valor do serviço", não "100% do valor". */
function quanto(percentual: number): string {
  return percentual === 100 ? "o valor do serviço" : `${percentual}% do valor do serviço`;
}

/**
 * Frases curtas e neutras de ramo ("serviço", "horário", "estabelecimento"), na
 * ordem em que o cliente decide. Lista vazia = nada a mostrar.
 *
 * As faixas seguem o banco: [G, ∞) grátis; [P, G) cobra o parcial (só se P < G;
 * com P >= G a faixa não existe); abaixo de P cobra a falta. Parcial 0% faz a
 * faixa do meio ser grátis, então o "sem custo" vai até onde de fato não cobra.
 */
export function linhasDaPolitica(
  p: PoliticaPublica | null,
  opcoes: { pedeSinal?: boolean } = {},
): string[] {
  const linhas: string[] = [];
  if (p) {
    const piso = Math.min(p.janelaParcialHoras, p.janelaGratuitaHoras);
    const parcialExiste = p.percentualParcial > 0 && piso < p.janelaGratuitaHoras;
    const faltaExiste = p.percentualFalta > 0;
    // sem nenhuma cobrança possível, a janela gratuita sozinha não informa nada
    if (parcialExiste || faltaExiste) {
      const semCustoAte = parcialExiste ? p.janelaGratuitaHoras : piso;
      if (semCustoAte > 0) {
        linhas.push(`Cancele até ${duracaoPorExtenso(semCustoAte)} antes do horário sem custo.`);
      }
      if (parcialExiste) {
        linhas.push(
          piso > 0
            ? `Entre ${duracaoPorExtenso(piso)} e ${duracaoPorExtenso(p.janelaGratuitaHoras)} antes do horário, o estabelecimento cobra ${quanto(p.percentualParcial)}.`
            : `Com menos de ${duracaoPorExtenso(p.janelaGratuitaHoras)} de antecedência, o estabelecimento cobra ${quanto(p.percentualParcial)}.`,
        );
      }
      if (faltaExiste) {
        linhas.push(
          piso > 0
            ? `Com menos de ${duracaoPorExtenso(piso)}, ou se faltar sem avisar, o estabelecimento cobra ${quanto(p.percentualFalta)}.`
            : `Se faltar sem avisar, o estabelecimento cobra ${quanto(p.percentualFalta)}.`,
        );
      }
    }
  }
  if (opcoes.pedeSinal) linhas.push(LINHA_DO_SINAL);
  return linhas;
}
