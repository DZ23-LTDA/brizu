/**
 * Aviso "este arquivo já foi enviado nesta conversa" (um por conversa).
 *
 * Fica na tela de Atendimento, e não no compositor, para sobreviver a trocar
 * de conversa e voltar: o compositor é remontado a cada conversa. Só a aba
 * atual o guarda (com o arquivo, para o "Enviar de novo"); recarregar a página
 * o perde, como antes. O aviso de uma conversa nunca vale para outra.
 */
export interface AvisoDeMidia {
  fileName: string;
  file: File;
}

export type AvisosDeMidia = Readonly<Record<string, AvisoDeMidia>>;

/** O aviso desta conversa, ou null. Só chaves próprias: um id como "constructor" não lê o protótipo. */
export function avisoDaConversa(avisos: AvisosDeMidia, conversaId: string): AvisoDeMidia | null {
  return Object.hasOwn(avisos, conversaId) ? (avisos[conversaId] ?? null) : null;
}

/** Devolve o mapa com o aviso da conversa trocado (ou removido, com null). Não muda o mapa recebido. */
export function definirAvisoDeMidia(
  avisos: AvisosDeMidia,
  conversaId: string,
  aviso: AvisoDeMidia | null,
): AvisosDeMidia {
  if (aviso) return { ...avisos, [conversaId]: aviso };
  if (!Object.hasOwn(avisos, conversaId)) return avisos;
  const restantes = { ...avisos };
  delete restantes[conversaId];
  return restantes;
}
