/**
 * Nome ou apelido de quem é atendido quando a reserva é para outra pessoa (R61).
 * Espelho de private.brizu_apelido_normalizar e private.brizu_apelido_valido
 * (migração 20261124003165): a tela confere antes de enviar e manda o texto já
 * normalizado; o banco confere de novo e é quem decide. O nome vai para o
 * lembrete do WhatsApp e para o cartão da agenda, por isso não aceita dígito,
 * ponto, quebra de linha nem marcação.
 */

/** Letras latinas, com acento: a mesma faixa do banco. */
const LETRAS = "A-Za-zÀ-ÖØ-öø-ÿĀ-ž";
const SO_PERMITIDOS = new RegExp(`^[${LETRAS}' -]+$`, "u");
const TEM_LETRA = new RegExp(`[${LETRAS}]`, "u");

export const APELIDO_MINIMO = 2;
export const APELIDO_MAXIMO = 40;

/** Apóstrofo tipográfico vira o simples; espaços em branco viram um só; vazio vira null. */
export function normalizarApelido(texto: string | null | undefined): string | null {
  if (texto == null) return null;
  const limpo = texto.replaceAll("’", "'").replace(/\s+/g, " ").trim();
  return limpo === "" ? null : limpo;
}

/** O apelido já normalizado passa na regra do banco? */
export function apelidoValido(apelido: string | null | undefined): boolean {
  if (apelido == null) return false;
  // char_length do banco conta caracteres, não unidades de UTF-16
  const tamanho = Array.from(apelido).length;
  return (
    tamanho >= APELIDO_MINIMO &&
    tamanho <= APELIDO_MAXIMO &&
    SO_PERMITIDOS.test(apelido) &&
    TEM_LETRA.test(apelido) &&
    !apelido.includes("  ") &&
    apelido === apelido.trim()
  );
}
