/** Os marcadores que o banco deixa no lugar do texto livre quando o cadastro é anonimizado (20261124003589). */
const MARCADORES = ["Apagado", "[removido]"];

/** O texto para a tela. O apagado diz que foi apagado, para não parecer erro nem resposta de alguém. */
export function textoOuApagado(texto: string): string {
  return MARCADORES.includes(texto) ? "texto apagado por privacidade" : texto;
}
