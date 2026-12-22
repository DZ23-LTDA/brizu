/**
 * Poses da mascote Sofia. "parada" é a imagem; as outras são clipes curtos (5 s) que tocam uma
 * vez e devolvem para "parada". Nenhum clipe repete sozinho: movimento automático nunca passa
 * de 5 s (WCAG 2.2.2).
 */
export const POSES_COM_CLIPE = ["acenando", "falando", "apontando"] as const;
export type Pose = "parada" | (typeof POSES_COM_CLIPE)[number];

/**
 * O que acontece com a mascote:
 * - "apareceu": entrou na tela e o navegador ficou ocioso;
 * - "voltou": a pessoa voltou à aba depois de um tempo fora;
 * - "chegou": a pessoa pôs o ponteiro ou o foco do teclado nela;
 * - "abriu": a pessoa abriu o cartão (a mascote fala);
 * - "indicou": a pessoa chegou ao link do WhatsApp no cartão (a mascote aponta para ele);
 * - "terminou": o clipe acabou, falhou ou a aba ficou oculta.
 */
export type EventoDaMascote = "apareceu" | "voltou" | "chegou" | "abriu" | "indicou" | "terminou";

/** Fora da aba por menos que isto, a volta não merece aceno. */
export const AUSENCIA_QUE_MERECE_ACENO_MS = 8000;

/**
 * O aceno nunca corta nem recomeça um clipe em andamento. Abrir o cartão e chegar ao link são
 * gestos da pessoa com resposta própria: trocam a pose na hora.
 */
export function proximaPose(atual: Pose, evento: EventoDaMascote): Pose {
  switch (evento) {
    case "terminou":
      return "parada";
    case "abriu":
      return "falando";
    case "indicou":
      return "apontando";
    default:
      return atual === "parada" ? "acenando" : atual;
  }
}
