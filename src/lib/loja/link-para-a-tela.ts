/**
 * Link de um aviso para uma tela do painel de UM estabelecimento. Passa por /escolher-contexto, que deixa esse
 * estabelecimento ativo e segue para a tela: direto em /admin/..., quem está sem sessão terminaria no Início, e quem
 * tem dois veria o que estivesse aberto por último.
 */
export type BuscaDoContexto = { loja?: string; tela?: string };

const UMA_TELA = /^[a-z][a-z-]{0,40}$/;

export const linkParaATelaDaLoja = (shopId: string, tela: string) =>
  `/escolher-contexto?loja=${encodeURIComponent(shopId)}&tela=${encodeURIComponent(tela)}`;

/** Só o nome de uma tela do painel: o endereço nunca leva para fora. */
export function lerBuscaDoContexto(busca: Record<string, unknown>): BuscaDoContexto {
  const { loja, tela } = busca;
  return typeof loja === "string" && typeof tela === "string" && UMA_TELA.test(tela)
    ? { loja, tela }
    : {};
}
