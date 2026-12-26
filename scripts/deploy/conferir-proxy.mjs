#!/usr/bin/env node
/**
 * Pré-checagem do deploy (SOMENTE LEITURA): o IP do cliente, chave dos limites
 * de pedidos, só vale se quem escreve o cabeçalho for o NOSSO proxy.
 *
 * Com TRUSTED_IP_HEADER preenchido (ex.: cf-connecting-ip), a origem tem de
 * aceitar pedidos só desse proxy; senão qualquer um escreve o cabeçalho e
 * escolhe o próprio balde. A restrição é declarada em TRUSTED_IP_ORIGEM_RESTRITA,
 * com texto que diga COMO (ex.: "firewall do servidor só aceita as faixas da
 * Cloudflare"). Isto é uma DECLARAÇÃO, não a prova: o script não enxerga a rede.
 * A prova é o pedido direto à origem, recusado (roteiro-de-deploy.md, 1.13).
 *
 *   node --env-file=<arquivo do ambiente> scripts/deploy/conferir-proxy.mjs
 * Saída 0 = ok; 1 = BLOQUEADOR.
 */
import { pathToFileURL } from "node:url";

/** Texto curto demais ("sim", "true") não documenta nada. */
const MINIMO_DA_DESCRICAO = 20;

/** Os problemas do ambiente para o deploy (lista vazia = ok). */
export function problemasDoProxy(env) {
  const cabecalho = (env.TRUSTED_IP_HEADER ?? "").trim();
  if (!cabecalho) return [];
  if ((env.TRUSTED_IP_ORIGEM_RESTRITA ?? "").trim().length >= MINIMO_DA_DESCRICAO) return [];
  return [
    `TRUSTED_IP_HEADER preenchido sem TRUSTED_IP_ORIGEM_RESTRITA (descreva, com pelo menos ${MINIMO_DA_DESCRICAO} caracteres, como a origem só aceita o proxy)`,
  ];
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const problemas = problemasDoProxy(process.env);
  if (problemas.length > 0) {
    for (const p of problemas) console.error(`BLOQUEADOR: ${p}`);
    process.exitCode = 1;
  } else {
    console.log("ok: declaração presente; NÃO prova a restrição (provar no ar, roteiro 1.13)");
  }
}
