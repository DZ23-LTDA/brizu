/**
 * Leitura de uma consulta inteira em páginas, por cursor (PLANO-BRIZU 2.3a e 2.3g).
 *
 * O PostgREST corta cada resposta (PGRST_DB_MAX_ROWS, 1000 no Brizu): uma
 * consulta de uma vez só volta truncada em silêncio. Cada página começa DEPOIS
 * da última linha lida (cursor na ordem total da consulta, ex.: horário e id),
 * nunca por posição: uma linha inserida ou apagada antes do ponto já lido não
 * desloca as páginas seguintes (por posição, isso repetia ou pulava linhas). A
 * leitura segue pelo tamanho REAL de cada página (o teto do servidor pode ser
 * menor que o pedido) e só termina na página vazia.
 *
 * Teto em LINHAS, com sentinela: lê até `maxLinhas + 1`. Exatamente
 * `maxLinhas` linhas cabem (a leitura seguinte, vazia, confirma o fim);
 * `maxLinhas + 1` é excesso e vira erro, nunca lista cortada.
 */

import { logger } from "@/lib/infra/logger";

export type RespostaDaPagina<T> = { data: T[] | null; error: unknown };

export class LeituraGrandeDemais extends Error {
  constructor(maxLinhas: number) {
    super(`mais de ${maxLinhas} linhas para mostrar de uma vez`);
    this.name = "LeituraGrandeDemais";
  }
}

type ConsultaPorId = {
  gt(coluna: "id", valor: string): ConsultaPorId;
  order(coluna: "id", opcoes: { ascending: boolean }): ConsultaPorId;
  limit(tamanho: number): PromiseLike<RespostaDaPagina<unknown>>;
};

type TudoLido<T> = { data: T[]; error: null } | { data: null; error: unknown };

/**
 * Todas as linhas de uma consulta, por cursor de `id`, para quem soma ou agrupa (a ordem não importa;
 * quem precisa de outra ordena depois). `montar()` devolve a consulta nova a cada página, com `id` no
 * select e SEM `order` nem `limit`. A resposta tem o formato do PostgREST.
 */
export async function lerTudoPorId<T>(
  montar: () => unknown,
  maxLinhas = 100_000,
): Promise<TudoLido<T>> {
  const lido = await lerTodasAsPaginas<T>(
    (depoisDe, tamanho) => {
      let consulta = montar() as ConsultaPorId;
      if (depoisDe) {
        const { id } = depoisDe as { id?: string };
        if (!id) throw new Error("a consulta paginada precisa trazer o id");
        consulta = consulta.gt("id", id);
      }
      return consulta.order("id", { ascending: true }).limit(tamanho) as PromiseLike<
        RespostaDaPagina<T>
      >;
    },
    { maxLinhas },
  );
  if (lido.tipo === "ok") return { data: lido.linhas, error: null };
  // quem trata o erro como "sem dados" não pode esconder que o teto foi passado
  if (lido.tipo === "erro" && lido.erro instanceof LeituraGrandeDemais) {
    logger.error("[leitura] teto de proteção passado: nada foi somado", lido.erro);
  }
  return { data: null, error: lido.tipo === "erro" ? lido.erro : new Error("leitura cancelada") };
}

/**
 * Como `lerTudoPorId`, para um filtro `.in()` com muitos valores: em lotes, para o endereço do pedido
 * não passar do limite do servidor.
 */
export async function lerTudoPorIdEmLotes<T>(
  valores: string[],
  montar: (lote: string[]) => unknown,
  maxLinhas = 100_000,
): Promise<TudoLido<T>> {
  const linhas: T[] = [];
  for (let i = 0; i < valores.length; i += 100) {
    const lote = valores.slice(i, i + 100);
    const r = await lerTudoPorId<T>(() => montar(lote), maxLinhas - linhas.length);
    if (r.data === null) return r;
    linhas.push(...r.data);
  }
  return { data: linhas, error: null };
}

type ResultadoDaLeitura<T> =
  | { tipo: "ok"; linhas: T[] }
  | { tipo: "erro"; erro: unknown }
  | { tipo: "cancelada" };

/**
 * `pedirPagina(depoisDe, tamanho)`: até `tamanho` linhas estritamente depois de
 * `depoisDe` na ordem da consulta (`null` = desde o começo).
 */
export async function lerTodasAsPaginas<T>(
  pedirPagina: (depoisDe: T | null, tamanho: number) => PromiseLike<RespostaDaPagina<T>>,
  opcoes: { pagina?: number; maxLinhas?: number; seguir?: () => boolean } = {},
): Promise<ResultadoDaLeitura<T>> {
  const pagina = opcoes.pagina ?? 1000;
  const maxLinhas = opcoes.maxLinhas ?? 60_000;
  const seguir = opcoes.seguir ?? (() => true);
  const linhas: T[] = [];
  for (;;) {
    // nunca pede além da sentinela (maxLinhas + 1)
    const tamanho = Math.min(pagina, maxLinhas + 1 - linhas.length);
    let r: RespostaDaPagina<T>;
    try {
      r = await pedirPagina(linhas.length > 0 ? linhas[linhas.length - 1] : null, tamanho);
    } catch (e) {
      // falha de rede (promessa rejeitada) é erro de leitura, não lista vazia
      if (!seguir()) return { tipo: "cancelada" };
      return { tipo: "erro", erro: e };
    }
    // trocou de tela, loja ou data no meio: para de ler já
    if (!seguir()) return { tipo: "cancelada" };
    if (r.error) return { tipo: "erro", erro: r.error };
    const lidas = r.data ?? [];
    if (lidas.length === 0) return { tipo: "ok", linhas };
    linhas.push(...lidas);
    if (linhas.length > maxLinhas)
      return { tipo: "erro", erro: new LeituraGrandeDemais(maxLinhas) };
  }
}
