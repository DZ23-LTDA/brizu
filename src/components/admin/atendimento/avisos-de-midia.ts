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

export type AvisosDeMidia = ReadonlyMap<string, AvisoDeMidia>;

/**
 * Teto de avisos guardados (com o arquivo) nesta aba: as conversas usadas por
 * último. Ao passar do limite, sai a de uso mais antigo. Despejo é melhor
 * esforço: o pedido segue na conversa (no banco); só o atalho "Enviar de novo"
 * e o aviso somem, e um reenvio pelo anexo continua possível.
 */
export const LIMITE_DE_AVISOS = 10;

/** O aviso desta conversa, ou null. */
export function avisoDaConversa(avisos: AvisosDeMidia, conversaId: string): AvisoDeMidia | null {
  return avisos.get(conversaId) ?? null;
}

/**
 * Devolve o mapa com o aviso da conversa trocado (ou removido, com null). Não
 * muda o mapa recebido. A recência é o último uso: quem recebe aviso de novo,
 * ou tem o aviso tocado ao ser aberto (tocarAvisoDeMidia), vai para o fim.
 */
export function definirAvisoDeMidia(
  avisos: AvisosDeMidia,
  conversaId: string,
  aviso: AvisoDeMidia | null,
): AvisosDeMidia {
  if (!aviso && !avisos.has(conversaId)) return avisos;
  const restantes = new Map(avisos);
  restantes.delete(conversaId);
  if (!aviso) return restantes;
  while (restantes.size >= LIMITE_DE_AVISOS) {
    const antiga = restantes.keys().next();
    if (antiga.done) break;
    restantes.delete(antiga.value);
  }
  restantes.set(conversaId, aviso);
  return restantes;
}

/**
 * Conversa aberta: se ela tem aviso, o aviso vai para o fim (é o mais recente
 * em uso). Sem aviso, devolve o mesmo mapa.
 */
export function tocarAvisoDeMidia(avisos: AvisosDeMidia, conversaId: string): AvisosDeMidia {
  const aviso = avisos.get(conversaId);
  if (!aviso) return avisos;
  let ultima: string | undefined;
  for (const chave of avisos.keys()) ultima = chave;
  if (ultima === conversaId) return avisos;
  const restantes = new Map(avisos);
  restantes.delete(conversaId);
  restantes.set(conversaId, aviso);
  return restantes;
}
