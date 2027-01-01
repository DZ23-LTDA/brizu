import type { CSSProperties } from "react";

/**
 * Caixa do aviso quando a imagem falha: com largura e altura em número (ou texto
 * só com dígitos), ocupa a largura do contêiner até a largura declarada e mantém
 * a proporção delas; com unidade ("48px", "100%"), vale o que veio. Com width e height inline fixos,
 * a capa da loja (600x750) virava uma caixa de 600 px num celular de 390:
 * estourava a tela e empurrava o conteúdo (CLS) no lugar da imagem.
 */
export function estiloDoAviso(
  width: number | string | undefined,
  height: number | string | undefined,
): CSSProperties {
  const w = Number(width);
  const h = Number(height);
  if (!(w > 0 && h > 0)) return { width, height };
  return { width: "100%", maxWidth: w, height: "auto", aspectRatio: `${w} / ${h}` };
}
