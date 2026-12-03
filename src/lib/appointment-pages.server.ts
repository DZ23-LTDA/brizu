/**
 * Percorre agendamentos em páginas ordenadas por (coluna, id), com cursor.
 *
 * Por que existe: as rotinas de confirmação e lembrete buscavam no máximo 200
 * linhas sem ordem. Agendamentos que nunca recebem a mensagem (sem telefone,
 * loja sem WhatsApp, entrega incerta) continuam elegíveis e podiam ocupar as
 * 200 vagas, deixando os novos sem confirmação. Com o cursor, cada execução
 * passa por todos os pendentes na ordem pedida, até o teto de linhas ou o
 * prazo — e parar antes do fim é devolvido como `truncado` (o restante fica
 * para a próxima execução), nunca ignorado. Toda consulta tem tempo limite:
 * nada fica pendurado além do prazo.
 */

type Resultado<T> = { data: T[] | null; error: unknown };

/** O mínimo do construtor de consulta do supabase-js usado aqui. */
export interface ConsultaPaginavel<T> extends PromiseLike<Resultado<T>> {
  order(coluna: string, opcoes: { ascending: boolean }): ConsultaPaginavel<T>;
  or(filtro: string): ConsultaPaginavel<T>;
  limit(n: number): ConsultaPaginavel<T>;
  abortSignal(sinal: AbortSignal): ConsultaPaginavel<T>;
}

/** `id` sozinho serve para tabelas sem horário (ex.: configurações de lembrete). */
export type Ordem = { coluna: "starts_at" | "created_at" | "id"; ascendente: boolean };

export const TAMANHO_PAGINA = 200;
export const TETO_LINHAS_POR_EXECUCAO = 5_000;
/** Prazo padrão de uma busca isolada; a rotina passa um prazo único (`ate`). */
export const PRAZO_POR_BUSCA_MS = 120_000;
/** Com menos que isto até o prazo, nenhuma consulta começa (não estoura o prazo). */
const MINIMO_PARA_CONSULTAR_MS = 1_000;
/** Nenhuma consulta isolada passa disto, mesmo com prazo sobrando. */
const TEMPO_MAXIMO_CONSULTA_MS = 15_000;

/** Valor entre aspas duplas para o filtro `or` do PostgREST (datas têm `:` e `+`). */
function aspas(valor: string): string {
  return `"${valor.replaceAll("\\", "\\\\").replaceAll('"', '\\"')}"`;
}

export async function percorrerAgendamentos<T extends { id: string } & Record<string, unknown>>(
  montar: () => ConsultaPaginavel<T>,
  cada: (linha: T) => Promise<void>,
  opcoes: {
    tamanhoPagina?: number;
    tetoLinhas?: number;
    /** instante-limite (ms desde a época): nenhuma linha começa depois dele */
    ate?: number;
    agora?: () => number;
    /** padrão: starts_at crescente (o horário mais próximo primeiro) */
    ordem?: Ordem;
  } = {},
): Promise<{ lidas: number; truncado: boolean; incerto?: true }> {
  const tamanho = opcoes.tamanhoPagina ?? TAMANHO_PAGINA;
  const teto = opcoes.tetoLinhas ?? TETO_LINHAS_POR_EXECUCAO;
  const agora = opcoes.agora ?? Date.now;
  const ate = opcoes.ate ?? agora() + PRAZO_POR_BUSCA_MS;
  const ordem = opcoes.ordem ?? { coluna: "starts_at", ascendente: true };
  const comparar = ordem.ascendente ? "gt" : "lt";
  let cursor: { valor: string; id: string } | null = null;
  let lidas = 0;
  /** a conferência final falhou: não dá para saber se sobrou (vira recuperação) */
  let incerto = false;
  const fim = (truncado: boolean) =>
    incerto ? { lidas, truncado, incerto: true as const } : { lidas, truncado };

  const pagina = (n: number, tempoMs: number) => {
    let consulta = montar().order(ordem.coluna, { ascending: ordem.ascendente });
    if (ordem.coluna !== "id") consulta = consulta.order("id", { ascending: ordem.ascendente });
    if (cursor) {
      const v = aspas(cursor.valor);
      const i = aspas(cursor.id);
      const c = ordem.coluna;
      consulta =
        c === "id"
          ? consulta.or(`id.${comparar}.${i}`)
          : consulta.or(`${c}.${comparar}.${v},and(${c}.eq.${v},id.${comparar}.${i})`);
    }
    return consulta
      .limit(n)
      .abortSignal(AbortSignal.timeout(Math.min(tempoMs, TEMPO_MAXIMO_CONSULTA_MS)));
  };

  /** Tempo até o prazo; abaixo do mínimo, nada de consulta nova. */
  const restante = () => ate - agora();

  /**
   * Parou antes do fim? Confere uma linha depois do cursor, se ainda houver
   * tempo para consultar dentro do prazo. Sem tempo, assume que sobrou: o
   * aviso de pendência pode sair a mais, a execução nunca passa do prazo.
   */
  const sobrou = async () => {
    if (restante() < MINIMO_PARA_CONSULTAR_MS) return true;
    try {
      const { data, error } = await pagina(1, restante());
      // conferência falhou ou estourou o tempo: não derruba a execução (o que
      // já foi entregue fica), mas marca incerto — quem chama trata como
      // recuperação, não como simples pendência
      if (error) {
        incerto = true;
        return true;
      }
      return (data ?? []).length > 0;
    } catch {
      incerto = true;
      return true;
    }
  };

  for (;;) {
    if (restante() < MINIMO_PARA_CONSULTAR_MS) return fim(await sobrou());
    const pedido = Math.min(tamanho, teto - lidas);
    const { data, error } = await pagina(pedido, restante());
    if (error) throw error;
    const linhas = data ?? [];
    for (const linha of linhas) {
      // prazo conferido antes de CADA linha: nada começa depois do limite
      if (agora() >= ate) return fim(await sobrou());
      await cada(linha);
      lidas++;
      cursor = { valor: String(linha[ordem.coluna]), id: linha.id };
    }
    if (linhas.length < pedido) return fim(false);
    if (lidas >= teto) return fim(await sobrou());
  }
}
