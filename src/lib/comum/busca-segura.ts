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

/**
 * Termo para buscar e-mail: além do permitido acima, "@", "." e "_" (que um
 * e-mail tem), sem espaço. Só vai ao filtro dentro de `valorEntreAspas`.
 */
export function termoDeEmailSeguro(entrada: string): string {
  return (entrada ?? "")
    .normalize("NFC")
    .replace(/[^\p{L}\p{N}@._+-]/gu, "")
    .slice(0, 80);
}

/** O texto parece telefone (só dígitos e os sinais de um número, com 2+ dígitos)? */
export function pareceTelefone(texto: string): boolean {
  const t = (texto ?? "").trim();
  return /^[\d\s+().-]+$/.test(t) && /\d.*\d/.test(t);
}

/** O termo tem algo pesquisável (letra ou número)? Só símbolos não é busca. */
export function temLetraOuNumero(texto: string): boolean {
  return /[\p{L}\p{N}]/u.test(texto ?? "");
}

/**
 * Valor entre aspas duplas para um filtro textual do PostgREST: dentro das
 * aspas, vírgula, ponto e parênteses são texto; aspas e barra invertida são
 * escapadas com barra (a regra do PostgREST, conferida no PostgREST local em
 * 2026-12-09: sem aspas, "a)b" altera o filtro em silêncio e "a,b" o quebra).
 */
export function valorEntreAspas(valor: string): string {
  return `"${valor.replaceAll("\\", "\\\\").replaceAll('"', '\\"')}"`;
}

/**
 * Filtro `.or()` de "contém o texto" em várias colunas, a partir do que a
 * pessoa digitou. `null` quando não sobra nada para buscar (não filtra).
 * Telefone: com `colunaTelefone`, também procura só os dígitos digitados.
 */
export function filtroContemTexto(
  entrada: string,
  colunas: string[],
  opcoes: { colunaTelefone?: string } = {},
): string | null {
  const bruto = (entrada ?? "").trim();
  const termo = termoDeBuscaSeguro(entrada);
  // dígitos sem corte: acima de 20 não é documento nem telefone, e cortar
  // mudaria o sentido da busca
  const digitos = bruto.replace(/\D/g, "");
  const digitosValidos = digitos.length >= 2 && digitos.length <= 20;
  const termos = new Set<string>();
  // só sinais ("+-", "'") não é busca: casaria quase tudo
  if (termo && temLetraOuNumero(termo)) termos.add(termo);
  // Documento ou telefone colado com máscara (só dígitos e ". - / ( )" e
  // espaço, de 8 a 20 dígitos: CEP, CPF, telefone, CNPJ): os dígitos entram
  // como variante a MAIS, para achar o gravado sem máscara. "12.345" ou "1.5"
  // não são documento; a pontuação em texto comum continua saindo.
  if (/^[\d\s./()-]+$/.test(bruto) && digitos.length >= 8 && digitos.length <= 20) {
    termos.add(digitos);
  }
  const partes: string[] = [];
  for (const t of termos) {
    for (const c of colunas) partes.push(`${c}.ilike.${valorEntreAspas(`%${t}%`)}`);
  }
  // telefone: sempre os dígitos na coluna de telefone (sem repetir condição)
  const tel = opcoes.colunaTelefone;
  if (tel && digitosValidos && !(termos.has(digitos) && colunas.includes(tel))) {
    partes.push(`${tel}.ilike.${valorEntreAspas(`%${digitos}%`)}`);
  }
  return partes.length ? partes.join(",") : null;
}
