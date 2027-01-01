import { ALL_BUSINESS_TYPES, VERTICALS, type VerticalDef } from "./verticals";

/**
 * Confere a vertical antes de qualquer filtro usá-la (falha cedo).
 *
 * Os portões da reserva pública comparam o tipo da loja com `trim().toLowerCase()`
 * e os filtros do banco usam `.in("business_type", businessTypes)`, que compara
 * exato. Uma lista vazia ou um tipo fora da forma canônica faria os dois lados
 * divergirem em silêncio (o banco sem achar a loja que o portão aceita, ou
 * vice-versa), então isso tem de quebrar no carregamento, não em produção.
 */
export function verticalConferida(vertical: VerticalDef): VerticalDef {
  if (vertical.businessTypes.length === 0) {
    throw new Error(`Vertical "${vertical.id}" sem tipos de negócio.`);
  }
  for (const tipo of vertical.businessTypes) {
    if (tipo !== tipo.trim().toLowerCase()) {
      throw new Error(`Vertical "${vertical.id}": tipo "${tipo}" fora da forma canônica.`);
    }
    // também pega "" e tipos que o motor não conhece (ex.: um ramo no lugar do tipo)
    if (!ALL_BUSINESS_TYPES.includes(tipo)) {
      throw new Error(`Vertical "${vertical.id}": tipo "${tipo}" não é um tipo de negócio.`);
    }
  }
  return vertical;
}

/**
 * A vertical que ESTE repositório opera: o Brizu (todos os ramos num produto só).
 * Server functions, filtros, componentes e SEO recebem esta constante.
 */
export const CURRENT_VERTICAL: VerticalDef = verticalConferida(VERTICALS.brizu);
