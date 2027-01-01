/**
 * Um lote das buscas do catálogo (R58 F0.3): "Mostrar mais resultados" pede o próximo pelo cursor
 * que veio no anterior. O cursor carrega uma marca dos filtros (e, no perto de mim, da posição
 * arredondada): vai só no corpo do pedido, nunca na URL, em log nem na medição.
 */

/** O que o navegador recebe de cada lote; o total do banco não vai (a tela não o mostra). */
export type LoteDoCatalogo<T> = {
  items: T[];
  tem_mais: boolean;
  /** pede o próximo lote; null = não há como pedir mais */
  proximo_cursor: string | null;
  /** o cursor não valia mais: este é o PRIMEIRO lote da mesma busca, e substitui a lista */
  recomecou?: true;
};

type RespostaDoBanco = {
  data: unknown;
  error: { code?: string; message?: string } | null;
};

/** O tamanho máximo que o banco aceita (migração 20261124003150). */
export const TAMANHO_MAXIMO_DO_CURSOR = 1000;

const cursorInvalido = (erro: RespostaDoBanco["error"]): boolean =>
  erro?.code === "22023" && erro.message === "cursor_invalido";

/**
 * Pede um lote. Cursor de outra busca, ou velho, recomeça do primeiro lote com os mesmos filtros,
 * uma vez só (o segundo pedido vai sem cursor, então não há como repetir). Qualquer outra falha
 * volta como null. `pedir` só recebe o cursor quando ele existe: o primeiro lote também funciona
 * num banco anterior à 3150, que não conhece o parâmetro.
 */
export async function pedirLoteDoCatalogo<T>(
  pedir: (comCursor: { _cursor?: string }) => PromiseLike<RespostaDoBanco>,
  cursor: string | undefined,
): Promise<LoteDoCatalogo<T> | null> {
  let resposta = await pedir(cursor ? { _cursor: cursor } : {});
  const recomecou = !!cursor && cursorInvalido(resposta.error);
  if (recomecou) resposta = await pedir({});
  // sem dado nenhum é falha, nunca "nenhum resultado"
  if (resposta.error || !resposta.data) return null;
  const lido = resposta.data as {
    items?: T[];
    total?: number;
    tem_mais?: boolean;
    proximo_cursor?: string | null;
  };
  const items = lido.items ?? [];
  return {
    items,
    // banco anterior à 3150: sem o campo, o total diz se a busca acabou aqui
    tem_mais: lido.tem_mais ?? (lido.total ?? 0) > items.length,
    proximo_cursor: lido.proximo_cursor ?? null,
    ...(recomecou ? { recomecou: true as const } : {}),
  };
}
