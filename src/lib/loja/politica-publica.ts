/**
 * Política de cancelamento da loja como o CLIENTE a vê antes de agendar.
 *
 * Os números vêm de `barber_cancellation_policies` (a mesma tabela que decide a
 * taxa na hora de cancelar) e a leitura pública fica em
 * politica-publica.functions.ts. Aqui só ficam o formato e o texto, sem rede,
 * para a tela e os testes usarem a mesma regra.
 *
 * Regra do banco (politica_de_cancelamento_do_agendamento), em horas de
 * antecedência `h`:
 *   h >= janela gratuita              → sem taxa
 *   janela parcial <= h < gratuita    → percentual parcial
 *   h < janela parcial                → percentual de falta
 * A falta sem aviso paga o mesmo percentual de falta.
 *
 * Nada aqui promete devolução de sinal: o banco não guarda essa regra.
 */
export type PoliticaPublica = {
  janelaGratuitaHoras: number;
  janelaParcialHoras: number;
  percentualParcial: number;
  percentualFalta: number;
};

function horas(n: number): string {
  return `${n} h`;
}

/**
 * Frases curtas e neutras de ramo ("serviço", "horário"), na ordem em que o
 * cliente decide. Lista vazia = nada a mostrar (a loja não cobra por cancelar).
 *
 * As faixas seguem o banco: [G, ∞) grátis; [P, G) cobra o parcial (só se P < G;
 * com P >= G a faixa não existe); abaixo de P cobra a falta. Parcial 0% faz a
 * faixa do meio ser grátis, então o "sem custo" vai até onde de fato não cobra.
 */
export function linhasDaPolitica(p: PoliticaPublica): string[] {
  const linhas: string[] = [];
  const piso = Math.min(p.janelaParcialHoras, p.janelaGratuitaHoras);
  const parcialExiste = p.percentualParcial > 0 && piso < p.janelaGratuitaHoras;
  const faltaExiste = p.percentualFalta > 0;
  // sem nenhuma cobrança possível, a janela gratuita sozinha não informa nada
  if (!parcialExiste && !faltaExiste) return linhas;

  const semCustoAte = parcialExiste ? p.janelaGratuitaHoras : piso;
  if (semCustoAte > 0) {
    linhas.push(`Cancele até ${horas(semCustoAte)} antes do horário sem custo.`);
  }
  if (parcialExiste) {
    linhas.push(
      piso > 0
        ? `Entre ${horas(piso)} e ${horas(p.janelaGratuitaHoras)} antes do horário, a loja cobra ${p.percentualParcial}% do valor do serviço.`
        : `Com menos de ${horas(p.janelaGratuitaHoras)} de antecedência, a loja cobra ${p.percentualParcial}% do valor do serviço.`,
    );
  }
  if (faltaExiste) {
    linhas.push(
      piso > 0
        ? `Com menos de ${horas(piso)}, ou se faltar sem avisar, a loja cobra ${p.percentualFalta}% do valor do serviço.`
        : `Se faltar sem avisar, a loja cobra ${p.percentualFalta}% do valor do serviço.`,
    );
  }
  return linhas;
}
