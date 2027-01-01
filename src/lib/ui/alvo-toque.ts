/**
 * Área de toque mínima de 44 × 44 px em telas de toque, sem mudar o visual.
 *
 * Para link ou botão pequeno de propósito (texto de rodapé, "Esqueceu a
 * senha?", ícone dentro de campo): um pseudo-elemento invisível, centrado,
 * aumenta só a área que recebe o toque. Sem tela de toque nada muda
 * (any-pointer: coarse cobre também notebook com tela de toque).
 *
 * Não use em controle que fica colado a outro igual (lista de checkboxes): a
 * área ampliada de um cobriria o vizinho. Nesse caso amplie o rótulo.
 *
 * O elemento precisa estar posicionado (relative, absolute...): use
 * `ALVO_TOQUE_RELATIVO` quando ele for estático.
 */
export const ALVO_TOQUE =
  "any-pointer-coarse:after:absolute any-pointer-coarse:after:left-1/2 any-pointer-coarse:after:top-1/2 any-pointer-coarse:after:h-11 any-pointer-coarse:after:w-[max(100%,2.75rem)] any-pointer-coarse:after:-translate-x-1/2 any-pointer-coarse:after:-translate-y-1/2 any-pointer-coarse:after:content-['']";

export const ALVO_TOQUE_RELATIVO = `relative ${ALVO_TOQUE}`;
