/** Quantas letras (grafemas: o que a pessoa lê como um caractere) o nome mostra antes de encurtar. */
export const LIMITE_VISIVEL = 48;
/** Extensão maior que isto não é extensão (ex.: nome com ponto no meio). */
const EXTENSAO_MAXIMA = 10;
/** Abaixo disto não há espaço para começo, "…" e fim: corta no começo. */
const LIMITE_MINIMO = 6;

const SEGMENTADOR = new Intl.Segmenter(undefined, { granularity: "grapheme" });

/** Quebra o texto em grafemas: emoji composto (ZWJ, bandeira, tom de pele) não é partido. */
function grafemas(texto: string): string[] {
  return Array.from(SEGMENTADOR.segment(texto), (parte) => parte.segment);
}

/**
 * Encurta um nome de arquivo no meio, com "…", e preserva a extensão (".pdf"
 * continua visível). O nome inteiro fica acessível no `title` e para o leitor de tela.
 * O resultado nunca passa do `limite` (em grafemas).
 */
export function nomeEncurtado(nome: string, limite = LIMITE_VISIVEL): string {
  const letras = grafemas(nome);
  if (letras.length <= limite) return nome;
  if (limite < LIMITE_MINIMO) return letras.slice(0, Math.max(limite, 0)).join("");

  const ponto = nome.lastIndexOf(".");
  let ext =
    ponto > 0 && grafemas(nome.slice(ponto)).length <= EXTENSAO_MAXIMA ? nome.slice(ponto) : "";
  // extensão que ocupa a metade do limite não é extensão: sobra espaço para o nome
  if (grafemas(ext).length > limite - LIMITE_MINIMO) ext = "";
  const base = grafemas(ext ? nome.slice(0, ponto) : nome);
  const extLetras = grafemas(ext);

  // "…" ocupa uma letra; o começo leva a maior parte e o fim o resto
  const sobra = limite - extLetras.length - 1;
  const inicio = Math.ceil(sobra * 0.6);
  const fim = sobra - inicio;
  return `${base.slice(0, inicio).join("")}…${base.slice(base.length - fim).join("")}${ext}`;
}
