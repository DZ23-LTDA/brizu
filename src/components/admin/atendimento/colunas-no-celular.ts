export type PainelNoCelular = "conversa" | "ficha";

/**
 * F11: no celular as três colunas do atendimento (lista, conversa e ficha)
 * viravam uma pilha sem caminho de volta. Abaixo de `md` mostra uma coluna por
 * vez: sem conversa aberta, a lista; com conversa, a conversa OU a ficha. No
 * computador (`md:`) as três continuam lado a lado, como antes.
 *
 * Sem ficha disponível (loja ainda não resolvida) o painel volta à conversa:
 * a tela do celular nunca fica sem nenhuma coluna.
 */
export function colunasNoCelular(
  temConversa: boolean,
  painel: PainelNoCelular,
  podeVerFicha: boolean,
) {
  const naFicha = temConversa && podeVerFicha && painel === "ficha";
  return {
    lista: temConversa ? "hidden md:flex" : "",
    conversa: !temConversa || naFicha ? "hidden md:flex" : "",
    ficha: naFicha ? "" : "hidden md:block",
  };
}
