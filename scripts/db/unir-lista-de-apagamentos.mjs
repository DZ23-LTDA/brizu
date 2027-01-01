#!/usr/bin/env node
// Une os arquivos da lista de apagamentos gravados antes do incidente, para
// private.brizu_reaplicar_apagamentos (roteiro, item 1.177). União, e não o último: um arquivo
// cortado não esconde um apagamento. Uso: node unir-lista-de-apagamentos.mjs <pasta> <hora do incidente, ISO>
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const CHAVES = {
  contas: (i) => `${i.pedido_id}|${i.user_id}`,
  mensagens: (i) => `${i.shop_id}|${i.external_id}`,
  fichas: (i) => `${i.pedido_id}`,
};

// o que cada item precisa trazer para a reaplicação achar a linha certa
const IDENTIFICADORES = {
  contas: ["pedido_id", "user_id"],
  mensagens: ["shop_id", "external_id"],
  fichas: ["pedido_id", "client_id", "shop_id"],
};
const inteiro = (tipo) => (item) => IDENTIFICADORES[tipo].every((campo) => item?.[campo]);

export function unir(pasta, antes) {
  const corte = Date.parse(antes);
  if (Number.isNaN(corte)) throw new Error("hora do incidente inválida");
  // sem fuso, o horário vale o da máquina de quem roda e o corte anda horas
  if (!/(Z|[+-]\d{2}:?\d{2})$/i.test(antes))
    throw new Error("hora do incidente sem fuso: use, por exemplo, 2026-12-26T11:00:00Z");
  const vistos = { contas: new Map(), mensagens: new Map(), fichas: new Map() };
  const ilegiveis = [];
  let lidos = 0;
  let depois = 0;
  for (const nome of readdirSync(pasta).sort()) {
    if (!/^apagamentos-.*\.json$/.test(nome)) continue;
    let lista;
    try {
      lista = JSON.parse(readFileSync(join(pasta, nome), "utf8"));
      const gerado = Date.parse(lista.gerado_em);
      const listas = Object.keys(CHAVES).every((tipo) => Array.isArray(lista[tipo]));
      if (Number.isNaN(gerado) || !listas) throw new Error("forma errada");
      if (gerado > corte) {
        depois++;
        continue;
      }
    } catch {
      ilegiveis.push(nome);
      continue;
    }
    lidos++;
    for (const [tipo, chave] of Object.entries(CHAVES)) {
      const bons = lista[tipo].filter(inteiro(tipo));
      // o item ruim fica de fora e o arquivo é avisado; os bons dele entram
      if (bons.length < lista[tipo].length && !ilegiveis.includes(nome)) ilegiveis.push(nome);
      for (const item of bons) vistos[tipo].set(chave(item), item);
    }
  }
  if (!lidos) throw new Error("nenhum arquivo legível anterior ao incidente");
  const saida = Object.fromEntries(Object.entries(vistos).map(([k, v]) => [k, [...v.values()]]));
  return { saida, lidos, ilegiveis, depois };
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const [pasta, antes] = process.argv.slice(2);
  const { saida, lidos, ilegiveis, depois } = unir(pasta, antes);
  console.error(
    `arquivos usados: ${lidos}; posteriores ao incidente, deixados de fora: ${depois}; ` +
      `ilegíveis ou com item ruim: ${ilegiveis.join(", ") || "nenhum"}`,
  );
  console.log(JSON.stringify(saida));
}
