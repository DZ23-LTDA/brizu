import { expect, test } from "@playwright/test";

/**
 * Contorno dos campos na tela (WCAG 1.4.11: 3:1), nos dois temas, no desktop e no
 * celular. O teste unitário confere os tokens; este confere o que o navegador
 * pinta de fato: um campo que perca a classe `border-input`, ou um estilo que a
 * cubra, reprova aqui.
 *
 * Precisa do app com o banco configurado: sem SUPABASE_URL, /login vira a tela de
 * erro depois de montar. Por isso roda no roteiro do agendamento
 * (scripts/e2e/agendamento-banco-local.sh), e não no job contraste-e2e do CI,
 * que sobe o app sem credenciais.
 */
const TELAS = [
  { nome: "desktop", width: 1280, height: 800 },
  { nome: "celular", width: 390, height: 844 },
];

for (const tema of ["light", "dark"] as const)
  for (const tela of TELAS)
    test(`contorno dos campos de /login: ${tema}, ${tela.nome}`, async ({ page }) => {
      await page.setViewportSize({ width: tela.width, height: tela.height });
      await page.addInitScript((t) => localStorage.setItem("vite-ui-theme", t), tema);
      await page.goto("/login");
      await expect(page.locator("html")).toHaveAttribute("data-theme", tema);
      // o campo só habilita com a tela pronta (hidratada); antes disso não se mede
      await expect(page.locator("#email")).toBeEnabled({ timeout: 30_000 });
      const campos = page.locator(
        "input:visible:not([type=checkbox]):not([type=radio]), select:visible, textarea:visible",
      );
      await expect(campos.first()).toBeVisible();
      const medidas = await campos.evaluateAll((elementos) =>
        elementos.map((el) => {
          const ctx = document.createElement("canvas").getContext("2d")!;
          const rgba = (cor: string) => {
            ctx.clearRect(0, 0, 1, 1);
            ctx.fillStyle = cor;
            ctx.fillRect(0, 0, 1, 1);
            return Array.from(ctx.getImageData(0, 0, 1, 1).data);
          };
          const luz = (c: number[]) => {
            const [r, g, b] = c.slice(0, 3).map((x) => {
              const v = x / 255;
              return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
            });
            return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
          };
          // fundo em volta do campo: o primeiro ancestral com cor opaca
          let fundo: number[] | null = null;
          for (let p = el.parentElement; p; p = p.parentElement) {
            const cor = rgba(getComputedStyle(p).backgroundColor);
            if (cor[3] === 255) {
              fundo = cor;
              break;
            }
          }
          const estilo = getComputedStyle(el);
          const contorno = rgba(estilo.borderTopColor);
          const [maior, menor] = [luz(contorno), luz(fundo ?? contorno)].sort((a, b) => b - a);
          return {
            campo: el.getAttribute("name") ?? el.getAttribute("type") ?? el.tagName,
            largura: parseFloat(estilo.borderTopWidth),
            opaco: contorno[3] === 255,
            razao: (maior! + 0.05) / (menor! + 0.05),
            comFundo: fundo !== null,
          };
        }),
      );
      expect(medidas.length).toBeGreaterThan(0);
      for (const m of medidas) {
        // sem fundo opaco a conta não vale: reprova em vez de presumir branco
        expect(m.comFundo, `${m.campo}: sem fundo opaco em volta`).toBe(true);
        expect(m.largura, `${m.campo}: sem contorno`).toBeGreaterThanOrEqual(1);
        expect(m.opaco, `${m.campo}: contorno transparente`).toBe(true);
        expect(m.razao, `${m.campo}: contorno fraco`).toBeGreaterThanOrEqual(3);
      }
    });
