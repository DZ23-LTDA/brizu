import { VERTICALS, type VerticalDef } from "./verticals";

/**
 * A vertical que ESTE repositório opera.
 *
 * É o único arquivo do núcleo de marketplace que difere entre `dz23barber` e
 * `dz23-beleza`. Todo o resto — server functions, filtros, componentes, SEO —
 * é idêntico byte a byte nos dois e recebe esta constante como parâmetro.
 */
export const CURRENT_VERTICAL: VerticalDef = VERTICALS.barber;
