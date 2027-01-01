/**
 * Prova de posse de um domínio próprio (PLANO-BRIZU 1.232): a dona publica um TXT em
 * `_brizu.<domínio>` e o servidor o lê. O resolvedor é parâmetro para o teste não depender de DNS.
 */
import { Resolver } from "node:dns/promises";

import { nomeDoRegistro, valorDoRegistro } from "@/lib/loja/registro-do-dominio";

export type Posse = "conferida" | "sem_registro" | "valor_errado" | "nao_consultado";

const PRAZO_DO_DNS_MS = 6_000;

/** Um DNS parado não prende o pedido nem a rotina: estourou, a consulta é cancelada (ECANCELLED). */
async function consultarTxt(nome: string): Promise<string[][]> {
  const resolver = new Resolver({ timeout: 3_000, tries: 2 });
  const prazo = setTimeout(() => resolver.cancel(), PRAZO_DO_DNS_MS);
  try {
    return await resolver.resolveTxt(nome);
  } finally {
    clearTimeout(prazo);
  }
}

export async function conferirPosse(
  dominio: string,
  codigo: string,
  resolver: (nome: string) => Promise<string[][]> = consultarTxt,
): Promise<Posse> {
  let registros: string[][];
  try {
    registros = await resolver(nomeDoRegistro(dominio));
  } catch (e) {
    const motivo = (e as NodeJS.ErrnoException).code;
    // "não existe" é resposta do DNS; o resto é falha de consulta, e não prova nada
    return motivo === "ENOTFOUND" || motivo === "ENODATA" ? "sem_registro" : "nao_consultado";
  }
  if (registros.length === 0) return "sem_registro";
  // um TXT longo chega em pedaços
  const esperado = valorDoRegistro(codigo);
  return registros.some((partes) => partes.join("").trim() === esperado)
    ? "conferida"
    : "valor_errado";
}
