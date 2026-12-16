/**
 * Medidas de layout de uma tela já carregada: o que passa da borda lateral e os controles
 * menores que 44 px num aparelho de toque. Mede o que o navegador desenhou.
 */
import type { Page } from "@playwright/test";

import type { Largura } from "./axe";

/** Larguras da passada visual: celular pequeno, celular comum, tablet e computador. */
export const LARGURAS_DA_PASSADA: Largura[] = [360, 390, 768, 1280].map((width) => ({
  nome: `${width}px`,
  width,
  height: 800,
  // abaixo disto o aparelho é de toque (any-pointer: coarse), como em abrirContexto
  celular: width < 1000,
}));

export type Medidas = {
  /** largura do documento maior que a da janela: aparece barra de rolagem horizontal */
  estouro: { pagina: number; janela: number } | null;
  /** elementos visíveis que passam da borda sem estarem num contêiner que rola ou corta */
  foraDaTela: string[];
  /** controles com área de toque menor que 44 px (a ampliada por pseudo-elemento conta) */
  alvosPequenos: string[];
};

export async function medirTela(page: Page, aparelhoDeToque: boolean): Promise<Medidas> {
  return page.evaluate((toque) => {
    const janela = document.documentElement.clientWidth;
    const visivel = (el: Element) => {
      const r = el.getBoundingClientRect();
      const s = getComputedStyle(el);
      return r.width > 0 && r.height > 0 && s.visibility !== "hidden" && s.display !== "none";
    };
    const nome = (el: Element) =>
      `${el.tagName.toLowerCase()}${el.id ? `#${el.id}` : ""} "${(el.textContent || el.getAttribute("aria-label") || "").trim().slice(0, 40)}"`;
    const rolaOuCorta = (el: Element) => {
      // inclui body e html: se o corte lateral vem deles, o que passa da borda não rola nem aparece,
      // e o estouro REAL (barra de rolagem horizontal) é medido à parte, por scrollWidth
      for (let p = el.parentElement; p; p = p.parentElement) {
        if (/(auto|scroll|hidden|clip)/.test(getComputedStyle(p).overflowX)) return true;
      }
      return false;
    };

    const pagina = document.documentElement.scrollWidth;
    const estouro = pagina > janela + 1 ? { pagina, janela } : null;

    const foraDaTela: string[] = [];
    for (const el of document.querySelectorAll("body *")) {
      if (!visivel(el) || rolaOuCorta(el)) continue;
      const r = el.getBoundingClientRect();
      if (r.right > janela + 1 || r.left < -1) foraDaTela.push(nome(el));
    }

    const alvosPequenos: string[] = [];
    if (toque) {
      const alvos = document.querySelectorAll(
        "a[href], button, input:not([type=hidden]), select, textarea, summary, [role=button], [role=tab], [role=switch], [role=checkbox], [role=radio], [role=menuitem], [role=option], [role=combobox], [role=slider]",
      );
      for (const el of alvos) {
        if (!visivel(el) || el.closest("[aria-hidden=true]")) continue;
        // atalho "pular para o conteúdo": só aparece com o foco
        if (/\bsr-only\b/.test(String(el.className))) continue;
        // link no meio de texto corrido é exceção da regra (WCAG 2.5.8)
        const pai = el.parentElement;
        const noTexto =
          el.tagName === "A" &&
          getComputedStyle(el).display === "inline" &&
          pai &&
          /^(P|LI|SPAN|SMALL|STRONG|EM)$/.test(pai.tagName) &&
          (pai.textContent || "").trim().length > (el.textContent || "").trim().length + 10;
        if (noTexto) continue;
        // caixa pequena de propósito, com o rótulo ao lado (que também marca) de 44 px
        const rotulo =
          (el.id ? document.querySelector(`label[for="${el.id}"]`) : null) ?? el.closest("label");
        if (rotulo && visivel(rotulo)) {
          const rr = rotulo.getBoundingClientRect();
          if (rr.height >= 44 && rr.width >= 44) continue;
        }
        // EXCEÇÃO DOCUMENTADA (aprovada): a grade densa da agenda (15 em 15 min) vale o mínimo AA
        // de 24 px (WCAG 2.5.8), porque o botão "Novo" (44 px) faz o mesmo com horário e profissional
        if (el.hasAttribute("data-alvo-denso")) {
          const caixa = el.getBoundingClientRect();
          if (caixa.width < 24 || caixa.height < 24)
            alvosPequenos.push(
              `${nome(el)} ${Math.round(caixa.width)}x${Math.round(caixa.height)}`,
            );
          continue;
        }
        el.scrollIntoView({ block: "center" });
        const r = el.getBoundingClientRect();
        // a própria caixa já tem 44 x 44 px
        if (r.width >= 44 && r.height >= 44) continue;
        const cx = r.left + r.width / 2;
        const cy = r.top + r.height / 2;
        // a área ampliada por pseudo-elemento (ALVO_TOQUE) também recebe o toque
        const acerta = (x: number, y: number) => {
          const h = document.elementFromPoint(x, y);
          return !!h && (h === el || el.contains(h));
        };
        const meioLargo = Math.max(r.width / 2, 22) - 0.1;
        const meioAlto = Math.max(r.height / 2, 22) - 0.1;
        // pontos nos quatro lados (a 0,1 px da borda de uma área de 44 x 44 px, ou da caixa se for
        // maior) e nas quatro diagonais (65%): cobre o formato todo sem exigir a ponta do canto
        // arredondado, e uma cruz de trechos estreitos não passa
        const pontos = [
          [-1, 0],
          [1, 0],
          [0, -1],
          [0, 1],
          [-0.65, -0.65],
          [0.65, -0.65],
          [-0.65, 0.65],
          [0.65, 0.65],
        ];
        const area44 = pontos.every(([dx, dy]) =>
          acerta(cx + dx! * meioLargo, cy + dy! * meioAlto),
        );
        if (!area44) {
          alvosPequenos.push(`${nome(el)} ${Math.round(r.width)}x${Math.round(r.height)}`);
        }
      }
      window.scrollTo(0, 0);
    }
    return {
      estouro,
      foraDaTela: foraDaTela.slice(0, 8),
      alvosPequenos: alvosPequenos.slice(0, 12),
    };
  }, aparelhoDeToque);
}
