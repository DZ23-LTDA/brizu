import { test, expect } from "@playwright/test";
import { LOJA, PROFISSIONAL, SERVICO } from "./support/agendamento";

// precisa da loja da fixture: scripts/e2e/agendamento-banco-local.sh (PC e CI)
test.skip(!process.env.E2E_BOOK_TOKEN, "sem a fixture do agendamento");

/**
 * PH-06 no celular (390 px): a faixa de dias do /agendar rola na horizontal; o dia ESCOLHIDO tem de estar dentro
 * da área visível da faixa logo depois de escolhido, mesmo sendo um dos últimos da lista (a faixa oferece 14 dias;
 * a 390 px cabem cerca de cinco). A hipótese vinda da captura de página inteira era que a faixa mostrava os dias
 * de 31 dez a 4 jan com o dia selecionado (23) fora da vista; o código pede scrollIntoView ao montar e ao trocar
 * (StepDate), e este teste mede o resultado no navegador. Não reserva nada.
 *
 * O clique é por dispatchEvent: o clique normal do Playwright já rola o contêiner até o botão antes de clicar, e
 * então o teste passaria mesmo sem o scrollIntoView do produto. Aqui a ÚNICA coisa que pode rolar a faixa é o app.
 */
test("celular: o dia escolhido no fim da faixa fica dentro da área visível da faixa", async ({
  page,
}) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`/agendar/${LOJA}`);
  await page.getByText(SERVICO).first().click();
  await page.getByText(PROFISSIONAL).first().click();

  const titulo = page.getByRole("heading", { name: /escolha a data/i });
  await expect(titulo).toBeVisible({ timeout: 30_000 });
  const dias = titulo.locator("..").getByRole("button");
  const total = await dias.count();
  expect(total, "a faixa tem dias a escolher").toBeGreaterThan(6);

  // o ÚLTIMO dia aberto da faixa (dia fechado fica desabilitado)
  let escolhido = -1;
  for (let i = total - 1; i >= 0; i -= 1) {
    if (await dias.nth(i).isEnabled()) {
      escolhido = i;
      break;
    }
  }
  expect(escolhido, "algum dia da faixa tem de estar aberto").toBeGreaterThanOrEqual(0);
  const alvo = dias.nth(escolhido);
  const faixa = alvo.locator("xpath=..");

  // ponto de partida: a faixa no começo e o dia escolhido FORA da área visível (senão o teste não prova nada)
  const antes = await faixa.evaluate((el, i) => {
    const b = el.querySelectorAll("button")[i]!.getBoundingClientRect();
    const f = el.getBoundingClientRect();
    return { rolagem: el.scrollLeft, foraDaVista: b.right > f.right + 1 };
  }, escolhido);
  expect(antes.rolagem).toBe(0);
  expect(antes.foraDaVista, "o dia escolhido começa fora da área visível").toBe(true);

  // escolhe o dia SEM deixar o Playwright rolar a faixa
  const rotulo = (await alvo.textContent())?.trim() ?? "";
  await alvo.dispatchEvent("click");
  await expect(page.getByRole("heading", { name: /escolha o horário/i })).toBeVisible({
    timeout: 30_000,
  });
  const selecionado = titulo.locator("..").locator("button[aria-pressed='true']");
  await expect(selecionado).toHaveCount(1);
  // o botão marcado é o que foi clicado (e não outro dia que por acaso está na vista)
  await expect(selecionado).toHaveText(rotulo);

  // quem rolou a faixa até o dia foi o app: espera o efeito e mede (getBoundingClientRect, 1 px de folga)
  await expect
    .poll(
      async () =>
        faixa.evaluate((el) => {
          const botao = el.querySelector("button[aria-pressed='true']") as HTMLElement;
          const b = botao.getBoundingClientRect();
          const f = el.getBoundingClientRect();
          return {
            rolou: el.scrollLeft > 0,
            dentro: b.left >= f.left - 1 && b.right <= f.right + 1,
          };
        }),
      { message: "o dia escolhido está fora da área visível da faixa", timeout: 5_000 },
    )
    .toEqual({ rolou: true, dentro: true });

  // a rolagem é só da faixa: a página não andou para o lado
  expect(await page.evaluate(() => window.scrollX)).toBe(0);
});
