/**
 * CNPJ como TEXTO, numérico ou alfanumérico (TEC-09).
 *
 * A Receita Federal passou a emitir CNPJ alfanumérico: os 12 primeiros
 * caracteres podem ser letras (A–Z) ou dígitos, e os 2 últimos (dígitos
 * verificadores) continuam numéricos. Exemplo do manual: 12.ABC.345/01DE-35.
 * Tratar o CNPJ com `onlyDigits` apagava as letras ("12ABC34501DE35" virava
 * "123450135"). Aqui o identificador canônico é: sem máscara, maiúsculo,
 * 14 caracteres, zeros à esquerda preservados.
 *
 * Dígito verificador (manual técnico da Receita): cada caractere vale
 * (código ASCII − 48), então '0'..'9' = 0..9 e 'A' = 17 … 'Z' = 42; pesos 5..2,9..2
 * para o 1º DV e 6..2,9..2 para o 2º; resto da divisão por 11 menor que 2 dá 0,
 * senão 11 − resto. O CNPJ só de números é um caso particular da mesma regra.
 */

/** Tira máscara e espaços e põe em maiúsculas; não descarta letras. */
export function normalizarCnpj(entrada: string): string {
  return (entrada ?? "").toUpperCase().replace(/[^0-9A-Z]/g, "");
}

const FORMATO = /^[0-9A-Z]{12}[0-9]{2}$/;

/** "12ABC34501DE35" → "12.ABC.345/01DE-35" (só para exibir; a entrada fora do formato volta igual). */
export function formatarCnpj(normalizado: string): string {
  if (!FORMATO.test(normalizado)) return normalizado;
  const c = normalizado;
  return `${c.slice(0, 2)}.${c.slice(2, 5)}.${c.slice(5, 8)}/${c.slice(8, 12)}-${c.slice(12)}`;
}

function digitoVerificador(base: string, pesos: number[]): number {
  let soma = 0;
  for (let i = 0; i < base.length; i++) soma += (base.charCodeAt(i) - 48) * pesos[i];
  const resto = soma % 11;
  return resto < 2 ? 0 : 11 - resto;
}

const PESOS_1 = [5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2];
const PESOS_2 = [6, 5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2];

/**
 * Só letras, números e os separadores da máscara (. / - espaço), em qualquer
 * posição (máscara livre: "11 222 333 0001 81" vale). Qualquer outro
 * caractere é erro de digitação e torna o CNPJ inválido.
 */
const CARACTERES_PERMITIDOS = /^[0-9A-Za-z./\-\s]*$/;

/** O CNPJ (já normalizado ou com máscara) tem formato e dígitos verificadores válidos? */
export function cnpjValido(entrada: string): boolean {
  // a normalização não pode "consertar" lixo: "11.222.333/0001-81!" é inválido
  if (!CARACTERES_PERMITIDOS.test(entrada ?? "")) return false;
  const c = normalizarCnpj(entrada);
  if (!FORMATO.test(c)) return false;
  // sequências repetidas passam no cálculo, mas não existem
  if (/^(.)\1{13}$/.test(c)) return false;
  const dv1 = digitoVerificador(c.slice(0, 12), PESOS_1);
  const dv2 = digitoVerificador(c.slice(0, 12) + dv1, PESOS_2);
  return c.endsWith(`${dv1}${dv2}`);
}

/** Mensagem para quem digitou um CNPJ que não passa na conferência. */
export const CNPJ_INVALIDO =
  "CNPJ inválido. Confira os 14 caracteres (números, ou letras e números no CNPJ novo).";
