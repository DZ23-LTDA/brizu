/**
 * Preço e duração de um serviço com um profissional: o valor próprio do vínculo
 * (professional_services) quando existe, senão o do serviço. É a mesma regra do banco
 * (dz23_validate_public_booking, migração 20261124003200).
 */
import { formatMoney } from "@/lib/reais";

export type ValorDoServico = { price: number; duration_minutes: number };

/** Vazio (nulo) = o do serviço. Zero é valor: serviço de cortesia com este profissional. */
export type ValorProprio = { price: number | null; duration_minutes: number | null };

export function valorEfetivo(
  servico: { price: number | null; duration_minutes: number | null },
  proprio: ValorProprio | null | undefined,
): ValorDoServico {
  return {
    price: Number(proprio?.price ?? servico.price ?? 0),
    duration_minutes: Number(proprio?.duration_minutes ?? servico.duration_minutes ?? 0),
  };
}

/** O preço como o cliente o lê, conforme services.preco_tipo. */
export function textoDoPreco(price: number | null, precoTipo: string | null | undefined): string {
  if (precoTipo === "a_combinar") return "a combinar";
  const valor = formatMoney(price);
  return precoTipo === "a_partir_de" ? `a partir de ${valor}` : valor;
}

/**
 * O preço de um atendimento: enquanto a equipe não fixa o valor final, o que foi anunciado. O banco grava
 * zero no "a combinar" (gatilho brizu_preco_a_confirmar), então valor a confirmar acima de zero é "a partir de".
 */
export function precoDoAtendimento(a: {
  price: number | null;
  preco_a_confirmar?: boolean;
}): string {
  const valor = Number(a.price ?? 0);
  if (!a.preco_a_confirmar) return formatMoney(valor);
  return textoDoPreco(valor, valor > 0 ? "a_partir_de" : "a_combinar");
}
