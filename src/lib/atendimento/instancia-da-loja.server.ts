import { lerAmbiente } from "@/lib/config/ambiente.server";

/**
 * Nome da conexão do WhatsApp no provedor. A chave da Evolution é uma só para todas as lojas, então
 * o nome gravado em shops.whatsapp_instance_name não basta para autorizar nada: o servidor só usa o
 * nome que ele mesmo deriva do id da loja, ou uma das variações `_rN` que o banco cria quando o
 * nome-base foi aposentado (evolution_nome_instancia, 20261124002090). O banco grava o id em minúsculas, mas as rotas
 * aceitam em maiúsculas: sem igualar, a conexão da própria loja pareceria de outra.
 */
export function instanceNameForShop(shopId: string): string {
  const id = shopId.toLowerCase().replace(/[^0-9a-z]/g, "");
  return `dz23_${id.slice(0, 24)}`;
}

const VARIACAO = /^(_r([2-9]|[1-9][0-9]+))?$/;

/** O nome da conexão se ele for mesmo desta loja; nulo se for de outra loja, da plataforma ou desconhecido. */
export function instanciaDaLoja(shopId: string, nome: string | null | undefined): string | null {
  const limpo = nome?.trim();
  const base = instanceNameForShop(shopId);
  if (!limpo?.startsWith(base) || !VARIACAO.test(limpo.slice(base.length))) return null;
  return limpo === lerAmbiente("OTP_WA_INSTANCE")?.trim() ? null : limpo;
}
