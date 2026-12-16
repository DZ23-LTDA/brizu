/**
 * Percorre a tela com Tab e devolve o que ficou com o foco ESCONDIDO atrás de
 * barra fixa (WCAG 2.4.11).
 */
import type { Page } from "@playwright/test";

export async function focoEncoberto(page: Page) {
  const encobertos: string[] = [];
  for (let i = 0; i < 60; i += 1) {
    await page.keyboard.press("Tab");
    const escondido = await page.evaluate(() => {
      const el = document.activeElement as HTMLElement | null;
      if (!el || el === document.body) return null;
      const r = el.getBoundingClientRect();
      if (!r.width || !r.height) return null;
      const fixas = [...document.querySelectorAll<HTMLElement>("body *")].filter(
        (n) => getComputedStyle(n).position === "fixed" && !n.contains(el) && n.offsetHeight > 0,
      );
      // encoberto = o elemento inteiro está debaixo de uma barra fixa
      const tampado = fixas.some((n) => {
        const f = n.getBoundingClientRect();
        return r.top >= f.top && r.bottom <= f.bottom && r.left >= f.left && r.right <= f.right;
      });
      return tampado ? (el.innerText || el.getAttribute("aria-label") || el.tagName).trim() : null;
    });
    if (escondido) encobertos.push(escondido);
  }
  return encobertos;
}
