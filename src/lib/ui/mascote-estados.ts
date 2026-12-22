/**
 * Poses da mascote Sofia. "parada" é a imagem; as outras são clipes curtos (5 s) que tocam uma
 * vez e devolvem para "parada". Nenhum clipe repete sozinho: movimento automático nunca passa
 * de 5 s (WCAG 2.2.2).
 */
export const POSES_COM_CLIPE = ["acenando"] as const;
export type Pose = "parada" | (typeof POSES_COM_CLIPE)[number];

/**
 * O que acontece com a mascote:
 * - "apareceu": entrou na tela e o navegador ficou ocioso;
 * - "voltou": a pessoa voltou à aba depois de um tempo fora;
 * - "chegou": a pessoa pôs o ponteiro ou o foco do teclado nela;
 * - "terminou": o clipe acabou, falhou ou a aba ficou oculta.
 */
export type EventoDaMascote = "apareceu" | "voltou" | "chegou" | "terminou";

/** Fora da aba por menos que isto, a volta não merece aceno. */
export const AUSENCIA_QUE_MERECE_ACENO_MS = 8000;

/** Um clipe em andamento nunca é cortado nem recomeçado por outro evento: só "terminou" o encerra. */
export function proximaPose(atual: Pose, evento: EventoDaMascote): Pose {
  if (evento === "terminou") return "parada";
  return atual === "parada" ? "acenando" : atual;
}
