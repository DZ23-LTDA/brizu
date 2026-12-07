/**
 * Termo de busca que vai dentro de um filtro TEXTUAL do PostgREST (`.or(...)`).
 *
 * Lá, vírgula, ponto, parênteses, aspas, `*`, `%`, `_` e barra mudam a sintaxe
 * do filtro. Em vez de tirar o que é perigoso, fica só o que é permitido:
 * letras, números, espaço, apóstrofo ("D'Ávila"), "+" e "-", até 80 caracteres
 * (AppSec item 11). O apóstrofo não tem significado na sintaxe do PostgREST.
 */
export function termoDeBuscaSeguro(entrada: string): string {
  return (entrada ?? "")
    .normalize("NFC")
    .replace(/[^\p{L}\p{N} '+-]/gu, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 80);
}
