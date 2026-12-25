import { DEFAULT_TZ } from "@/lib/comum/datetime";

/**
 * O fuso do estabelecimento para as telas do cliente que não leem a loja
 * (Meus agendamentos: calendário e "Avisar que vou atrasar"). Hoje é um só: o
 * banco só aceita America/Sao_Paulo (gatilho trg_shops_fuso_unico e a constraint
 * shops_timezone_unico_chk, migração 20261124001480). Quando o fuso virar
 * por loja, é AQUI que se troca; nenhuma tela escreve o fuso por conta própria.
 */
export function fusoDaLojaParaCliente(): string {
  return DEFAULT_TZ;
}
