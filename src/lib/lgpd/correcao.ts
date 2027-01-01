import { z } from "zod";

/** O que a pessoa pode pedir e, na correção, o que ela pode marcar como errado (migração 20261124003567). */
export const TIPOS_DE_PEDIDO = [
  { valor: "exclusao_na_loja", texto: "Apagar meus dados", etiqueta: "Apagar" },
  { valor: "correcao", texto: "Corrigir um dado", etiqueta: "Correção" },
] as const;
/** O que se pede hoje. A cópia já existe no banco, mas ninguém a registra antes da 20261124003568. */
export type TipoPedivel = (typeof TIPOS_DE_PEDIDO)[number]["valor"];

export const CAMPOS_DA_CORRECAO = [
  { valor: "nome", texto: "Nome" },
  { valor: "telefone", texto: "Telefone" },
  { valor: "email", texto: "E-mail" },
  { valor: "aniversario", texto: "Aniversário" },
  { valor: "outro", texto: "Outro" },
] as const;
export type CampoDaCorrecao = (typeof CAMPOS_DA_CORRECAO)[number]["valor"];
export const camposDaCorrecao = z.array(z.enum(CAMPOS_DA_CORRECAO.map((c) => c.valor))).min(1);

/** O que se pede, no balcão e na página: a correção diz o que está errado, e a exclusão não leva campo nenhum. */
export const oQueSePede = z.discriminatedUnion("tipo", [
  z.object({ tipo: z.literal("exclusao_na_loja") }).strict(),
  z.object({ tipo: z.literal("correcao"), campos: camposDaCorrecao }).strict(),
]);

export const etiquetaDoTipo = (tipo: TipoPedivel): string =>
  TIPOS_DE_PEDIDO.find((t) => t.valor === tipo)!.etiqueta;

/** "Nome e telefone", na ordem da lista. */
export function camposEmTexto(campos: readonly CampoDaCorrecao[]): string {
  const nomes = CAMPOS_DA_CORRECAO.filter((c) => campos.includes(c.valor)).map((c, i) =>
    i === 0 ? c.texto : c.texto.toLowerCase(),
  );
  return new Intl.ListFormat("pt-BR", { type: "conjunction" }).format(nomes);
}

export const FICHA_COM_CONTA =
  "Esta pessoa tem conta no Brizu. O telefone e o e-mail só mudam pela conta dela.";
export const NUMERO_DE_OUTRA_FICHA = "Esse número já é de outra ficha deste estabelecimento.";

/** O que está marcado na tela. */
export type OQuePedir = { tipo: TipoPedivel; campos: CampoDaCorrecao[] };
export const PEDIDO_INICIAL: OQuePedir = { tipo: "exclusao_na_loja", campos: [] };
/** Como o servidor recebe: a exclusão não leva campo nenhum. */
export const paraEnviar = (p: OQuePedir) =>
  p.tipo === "correcao" ? { tipo: p.tipo, campos: p.campos } : { tipo: p.tipo };
export const pedidoCompleto = (p: OQuePedir) => p.tipo !== "correcao" || p.campos.length > 0;
