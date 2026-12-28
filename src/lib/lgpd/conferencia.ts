/** Como o estabelecimento conferiu quem fez um pedido sem ter conta (migração 20261124003392). */
export type Conferencia = "pessoalmente" | "pelo_telefone" | "documento";

const CONFERENCIAS = [
  { valor: "pessoalmente", texto: "Pessoalmente, já conheço" },
  { valor: "pelo_telefone", texto: "Falei com ela pelo número cadastrado" },
  { valor: "documento", texto: "Vi um documento com foto" },
] as const satisfies ReadonlyArray<{ valor: Conferencia; texto: string }>;

/**
 * No pedido que veio da página, e para trocar o telefone, falar pelo mesmo número não confere ninguém: ele pode ter mudado
 * de dono. O banco recusa.
 */
export const conferenciasPara = (exigePresenca: boolean) =>
  CONFERENCIAS.filter((c) => !exigePresenca || c.valor !== "pelo_telefone");
