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

export type RespostaDaPagina<T> = { data: T[] | null; error: unknown };

export class LeituraGrandeDemais extends Error {
  constructor(maxLinhas: number) {
    super(`mais de ${maxLinhas} linhas para mostrar de uma vez`);
    this.name = "LeituraGrandeDemais";
  }
}

export type ResultadoDaLeitura<T> =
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
