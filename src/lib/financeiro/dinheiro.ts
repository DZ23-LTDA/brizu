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
 * valor acima de `MAX_CENTAVOS` (int4). Quem chama trata NaN como "valor inválido".
 */
const MILHAR_COM_VIRGULA = /^(\d{1,3}(?:\.\d{3})+)(?:,(\d{1,2}))?$/;
const SEM_MILHAR_VIRGULA = /^(\d+)(?:,(\d{1,2}))?$/;
const PONTO_DECIMAL = /^(\d+)\.(\d{1,2})$/;

/**
 * Maior valor aceito, em centavos: o máximo de `integer` (int4), o tipo de TODAS as colunas
 * `*_cents` do banco (R$ 21.474.836,47). Leitura e escrita usam o mesmo limite: todo valor
 * que o banco guarda vira texto e volta nos mesmos centavos.
 */
const MAX_CENTAVOS = 2_147_483_647;
/** Antes de converter: mais dígitos que isso já passa do limite (e do inteiro seguro). */
const MAX_REAIS_DIGITOS = 8;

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
  const centavos = Number(semZerosAEsquerda) * 100 + Number(casas.padEnd(2, "0"));
  return centavos > MAX_CENTAVOS ? Number.NaN : centavos;
}

/**
 * Centavos (inteiro) → texto para o campo, no formato que a pessoa digita: 123456 → "1.234,56".
 * Sem "R$" e sem ponto flutuante. Valor que não é inteiro entre 0 e `MAX_CENTAVOS` vira ""
 * (campo vazio): nada que a leitura recusaria é mostrado como se fosse editável.
 */
export function centavosParaTexto(centavos: number): string {
  if (!Number.isSafeInteger(centavos) || centavos < 0 || centavos > MAX_CENTAVOS) return "";
  const reais = Math.floor(centavos / 100).toString();
  const casas = (centavos % 100).toString().padStart(2, "0");
  const comMilhar = reais.replace(/\B(?=(\d{3})+(?!\d))/g, ".");
  return `${comMilhar},${casas}`;
}

/** Mensagem única para valor em reais que não dá para ler sem adivinhar. */
export const AVISO_FORMATO_REAIS =
  "Use o formato 1.234,56 (até 2 casas depois da vírgula e no máximo R$ 21.474.836,47).";

/**
 * Centavos do texto de um campo: `null` quando está vazio, `NaN` quando não dá para ler sem
 * adivinhar ("1,234", "12abc"), senão o inteiro. Quem grava confere `Number.isFinite`.
 */
export function centavosDoCampo(texto: string): number | null {
  return texto.trim() === "" ? null : reaisParaCentavos(texto);
}

/** O valor contado no caixa, em centavos (zero vale), ou nulo enquanto o campo não dá para usar. */
export function contadoDoCampo(texto: string): number | null {
  const v = centavosDoCampo(texto);
  return v !== null && Number.isFinite(v) && v >= 0 ? v : null;
}
