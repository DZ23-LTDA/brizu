/**
 * Dimensão 6 (acessibilidade), fatia 4, J2: o login da dona só com o teclado, do campo de e-mail ao
 * painel, sem tocar no mouse. A senha de teste é digitada de verdade; por isso este arquivo desliga
 * trace, vídeo e captura de tela (test.use só vale no topo do arquivo): ela não vai a nenhum arquivo.
 *
 * Roda no grupo 3 de scripts/e2e/agendamento-banco-local.sh.
 */
import { abrirContexto, carregarTela, LARGURAS } from "./support/axe";
import { expect, test } from "./support/equipe-de-teste";
import { requireE2EEnv } from "./support/safety";

test.use({ trace: "off", video: "off", screenshot: "off" });
test.describe.configure({ timeout: 180_000 });

const DESKTOP = LARGURAS.filter((l) => !l.celular);

test("teclado (J2): login da dona só com o teclado, desktop 1280, light", async ({ browser }) => {
  const email = requireE2EEnv("E2E_DONA_EMAIL");
  const senha = requireE2EEnv("E2E_DONA_SENHA");
  const ctx = await abrirContexto(browser, DESKTOP[0]!, "light");
  const page = await ctx.newPage();
  try {
    await carregarTela(page, "/login", /^Acesse sua conta$/, "light");
    const campoEmail = page.locator("#email");
    // Tab até o campo de e-mail, como quem não usa mouse
    for (
      let i = 0;
      i < 40 && !(await campoEmail.evaluate((el) => el === document.activeElement));
      i += 1
    ) {
      await page.keyboard.press("Tab");
    }
    await expect(campoEmail).toBeFocused();
    await page.keyboard.type(email);
    await page.keyboard.press("Tab");
    // a ordem do Tab é a visual: "Esqueceu a senha?" fica na linha do rótulo, ACIMA do campo da senha
    await expect(page.getByRole("button", { name: "Esqueceu a senha?" })).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(page.locator("#password")).toBeFocused();
    await page.keyboard.type(senha);
    await page.keyboard.press("Enter");
    // a dona da semente tem DOIS contextos (dona da loja A e profissional dela: painel-do-profissional.sql),
    // então depois do login o app pergunta "Como você quer entrar?"; o teste escolhe o contexto de
    // dona só com o teclado (Tab até o cartão e Enter), o que também prova a escolha acessível
    await page.waitForURL((u) => !/^\/login/.test(u.pathname), { timeout: 60_000 });
    if (/^\/escolher-contexto/.test(new URL(page.url()).pathname)) {
      await expect(
        page.getByRole("heading", { level: 1, name: "Como você quer entrar?" }),
      ).toBeVisible();
      let achouCartao = false;
      for (let i = 0; i < 20 && !achouCartao; i += 1) {
        await page.keyboard.press("Tab");
        const doDono = await page.evaluate(
          () =>
            document.activeElement?.getAttribute("role") === "button" &&
            /\(Dono\)/.test(document.activeElement.textContent ?? ""),
        );
        achouCartao = doDono;
      }
      // sem o cartão alcançável por Tab não há escolha só com teclado: falha aqui, não no Enter errado
      expect(achouCartao, 'o cartão "(Dono)" não recebeu foco por Tab em 20 tentativas').toBe(true);
      await page.keyboard.press("Enter");
    }
    // saiu do login e da escolha, e chegou a uma tela do painel
    await page.waitForURL((u) => !/^\/(login|escolher-contexto)/.test(u.pathname), {
      timeout: 60_000,
    });
    await expect(page.getByRole("heading", { level: 1 }).first()).toBeVisible({
      timeout: 60_000,
    });
  } finally {
    await ctx.close();
  }
});
