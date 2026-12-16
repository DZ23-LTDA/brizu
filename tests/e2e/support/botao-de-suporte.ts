/**
 * Medição do botão flutuante de suporte (WhatsApp) contra o que fica no rodapé da tela:
 * a barra de abas da conta do cliente e o botão de novo agendamento do painel.
 * Mede o que o navegador desenhou, não a classe: é a posição real que importa.
 */
import { expect, type Page } from "@playwright/test";

import type { Largura } from "./axe";

export const BOTAO_DE_SUPORTE = 'a[aria-label="Falar com a Sofia no WhatsApp"]';

/** Celular pequeno, celular comum, tablet e as duas larguras de computador. */
export const LARGURAS_DO_BOTAO: Largura[] = [360, 390, 768, 1024, 1280].map((width) => ({
  nome: `${width}px`,
  width,
  height: 800,
  celular: width < 1000,
}));

/** Altura da barra de início do iPhone com tela cheia, em px. */
export const AREA_SEGURA_IPHONE = 34;

type Caixa = { top: number; bottom: number; left: number; right: number };

const seCruzam = (a: Caixa, b: Caixa) =>
  !(a.right <= b.left || a.left >= b.right || a.bottom <= b.top || a.top >= b.bottom);

/** Espera o botão aparecer: ele só entra 3 s depois da tela. */
export async function esperarBotao(page: Page) {
  await expect(page.locator(BOTAO_DE_SUPORTE)).toBeVisible({ timeout: 30_000 });
}

/**
 * O botão não pode existir nos painéis internos. Espera mais que os 3 s em que ele entraria
 * na tela e confirma que nem o botão nem o aviso estão no documento.
 */
export async function esperarSemBotao(page: Page) {
  await page.waitForTimeout(4_500);
  await expect(page.locator(BOTAO_DE_SUPORTE)).toHaveCount(0);
  await expect(page.getByRole("complementary", { name: "Suporte ao cliente" })).toHaveCount(0);
}

/** Simula a área segura inferior do iPhone (a barra de início sobre o rodapé). */
export async function simularAreaSegura(page: Page, baixo: number) {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Emulation.setSafeAreaInsetsOverride", { insets: { bottom: baixo } });
}

/**
 * Mede o botão de suporte contra os elementos pedidos.
 * `cobre`: nomes dos elementos que o botão cobre, no todo ou em parte.
 */
export async function medirBotao(page: Page, seletorDosOutros: string) {
  return page
    .evaluate(
      ({ botao, outros }) => {
        const b = document.querySelector(botao)!.getBoundingClientRect();
        const caixa = (r: DOMRect) => ({
          top: r.top,
          bottom: r.bottom,
          left: r.left,
          right: r.right,
        });
        return {
          botao: caixa(b),
          altura: innerHeight,
          outros: [...document.querySelectorAll(outros)].map((el) => ({
            nome: (el.textContent || el.getAttribute("aria-label") || el.tagName).trim(),
            caixa: caixa(el.getBoundingClientRect()),
          })),
        };
      },
      { botao: BOTAO_DE_SUPORTE, outros: seletorDosOutros },
    )
    .then((m) => ({
      ...m,
      cobre: m.outros.filter((o) => seCruzam(m.botao, o.caixa)).map((o) => o.nome),
    }));
}
