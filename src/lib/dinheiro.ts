/**
 * Valor em reais digitado pela pessoa → centavos (inteiro), sem ponto flutuante.
 *
 * Aceita, com ou sem "R$" e espaços nas pontas:
 *   "1234"        → 123400
 *   "1.234"       → 123400   (ponto seguido de 3 dígitos é milhar, como no Brasil)
 *   "1.234,56"    → 123456   (milhar com ponto, decimal com vírgula)
 *   "1234,56"     → 123456
 *   "1234,5"      → 123450
 *   "1234.56"     → 123456   (ponto com 1 ou 2 casas é decimal)
 *   "R$ 1.234,56" → 123456
 *
 * Recusa (devolve NaN) tudo que for ambíguo ou malformado, para nunca gravar um
 * valor diferente do que a pessoa quis: vazio, negativo, mais de 2 casas
 * decimais ("1,234" / "12,345"), vírgula como milhar ("1,234.56"), milhar mal
 * agrupado ("1.23,45", "12.34.567"), separador repetido ("1.234.56"), letras e
 * valor acima do limite seguro. Quem chama trata NaN como "valor inválido".
 */
const MILHAR_COM_VIRGULA = /^(\d{1,3}(?:\.\d{3})+)(?:,(\d{1,2}))?$/;
const SEM_MILHAR_VIRGULA = /^(\d+)(?:,(\d{1,2}))?$/;
const PONTO_DECIMAL = /^(\d+)\.(\d{1,2})$/;

/**
 * No máximo 7 dígitos de reais (R$ 9.999.999,99 = 999.999.999 centavos): cabe em
 * integer (int4) no banco. Acima disso é erro de digitação, não valor.
 */
const MAX_REAIS_DIGITOS = 7;

export function reaisParaCentavos(texto: string): number {
  if (typeof texto !== "string") return Number.NaN;
  // "R$" opcional na frente; espaços comuns e não-quebráveis nas pontas e depois do "R$"
  const limpo = texto
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^R\$\s?/i, "")
    .trim();
  if (!limpo) return Number.NaN;

  let inteiro: string;
  let casas: string;
  let m = MILHAR_COM_VIRGULA.exec(limpo);
  if (m) {
    inteiro = m[1].replace(/\./g, "");
    casas = m[2] ?? "";
  } else if ((m = SEM_MILHAR_VIRGULA.exec(limpo))) {
    inteiro = m[1];
    casas = m[2] ?? "";
  } else if ((m = PONTO_DECIMAL.exec(limpo))) {
    inteiro = m[1];
    casas = m[2];
  } else {
    return Number.NaN;
  }

  const semZerosAEsquerda = inteiro.replace(/^0+(?=\d)/, "");
  if (semZerosAEsquerda.length > MAX_REAIS_DIGITOS) return Number.NaN;
  return Number(semZerosAEsquerda) * 100 + Number(casas.padEnd(2, "0"));
}
