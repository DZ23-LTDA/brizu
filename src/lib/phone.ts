/**
 * Telefone num lugar só (correção 6 do diagnóstico de desemaranho).
 *
 * Cada função abaixo é UMA das regras que já existiam espalhadas pelo código,
 * com o mesmo comportamento de antes (o teste de equivalência
 * `tests/unit/phone-equivalencia.test.ts` compara cada uma com a versão
 * antiga). As regras divergem entre si de propósito ou por engano; a escolha
 * de unificar fica para depois, ponto a ponto.
 */

/** Só os dígitos (nulo ou vazio vira ""). */
export function soDigitos(valor: string | null | undefined): string {
  return (valor ?? "").replace(/\D/g, "");
}

/** Tem pelo menos 10 dígitos (DDD + número), contando só os dígitos. */
export function temDddENumero(valor: string | null | undefined): boolean {
  return soDigitos(valor).length >= 10;
}

/**
 * DDI 55 pelo TAMANHO (lista de espera e pedido de avaliação): menos de 10
 * dígitos é inválido (null); 10 ou 11 dígitos ganham o 55; 12 ou mais ficam
 * como vieram (já teriam o DDI). Contrato string estrito, como antes: nulo
 * lança TypeError (quem chama passa `?? ""` ou só chama com telefone).
 */
export function comDdi55PeloTamanho(valor: string): string | null {
  const digitos = valor.replace(/\D/g, "");
  if (digitos.length < 10) return null;
  return digitos.length <= 11 ? `55${digitos}` : digitos;
}

/**
 * DDI 55 pelo PREFIXO (login por WhatsApp): sem dígitos, ""; começando com 55,
 * fica como veio; senão ganha o 55. Não olha o tamanho.
 */
export function comDdi55PeloPrefixo(valor: string | null | undefined): string {
  // `||` como o código antigo: qualquer valor falso vira vazio
  const digitos = (valor || "").replace(/\D/g, "");
  if (!digitos) return "";
  return digitos.startsWith("55") ? digitos : `55${digitos}`;
}

/**
 * Telefone para o contato do Google (formato +DDI…): com "+" digitado,
 * respeita o país; 12 ou mais dígitos começando com 55 viram +55…; 10 ou 11
 * dígitos com DDD brasileiro (dois dígitos de 1 a 9) ganham +55; o resto vai
 * como foi digitado (sem espaços nas pontas). Sem dígitos: null.
 */
export function paraContatoGoogle(valor: string | null | undefined): string | null {
  const bruto = (valor ?? "").trim();
  const digitos = soDigitos(bruto);
  if (!digitos) return null;
  if (bruto.startsWith("+")) return `+${digitos}`;
  if (digitos.length >= 12 && digitos.startsWith("55")) return `+${digitos}`;
  // DDD brasileiro: dois dígitos de 1 a 9 (11 a 99, sem zero).
  if ((digitos.length === 10 || digitos.length === 11) && /^[1-9][1-9]/.test(digitos)) {
    return `+55${digitos}`;
  }
  return bruto;
}
