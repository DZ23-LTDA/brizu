import { test, expect, type Page } from "@playwright/test";
import { assertMutableE2ETarget, requireE2EEnv } from "./support/safety";

/**
 * O cliente mudando o próprio horário — cancelar e remarcar.
 *
 * Este arquivo nasceu de um defeito que só um cliente COMUM revela:
 * `cancel_appointment` autorizava o dono do agendamento por `clients.user_id`
 * OU `clients.auth_user_id`; `reschedule_appointment` só por `user_id`. E
 * `link_clients_to_auth_user`, a função que vincula um cliente à conta dele,
 * preenche exclusivamente `auth_user_id`. Resultado: o cliente cancelava e não
 * conseguia remarcar — o produto empurrava para a ação destrutiva porque a
 * construtiva estava quebrada.
 *
 * Por isso o teste NÃO usa `e2e@dz23.test`: essa conta é dona da barbearia, e
 * `is_shop_member` responde verdadeiro antes de a autorização de "próprio
 * cliente" ser sequer avaliada. Usa `cliente-puro@dz23.test`, semeado por
 * tests/e2e/fixtures/cliente-comum.sql, que não é dono nem membro de nada.
 *
 * A verificação de que a mudança PEGOU é sempre depois de um reload: a tela
 * pode se atualizar com estado local e mentir; a lista relida vem do banco.
 */

/**
 * Serial e nesta ordem: os três testes agem sobre O MESMO agendamento da
 * fixture, e o último cancela. Em paralelo, "remarcar" e "cancelar" disputam a
 * mesma linha e um dos dois perde por corrida — falha de arranjo do teste, não
 * do produto. Reaplicar tests/e2e/fixtures/cliente-comum.sql antes de cada
 * execução recria o agendamento.
 */
test.describe.configure({ mode: "serial" });

const EMAIL = process.env.E2E_CLIENT_EMAIL ?? "cliente-puro@dz23.test";

async function entrarComoCliente(page: Page) {
  assertMutableE2ETarget("appointment cancellation/reschedule");
  const password = requireE2EEnv("E2E_CLIENT_PASSWORD");
  await page.goto("/login");
  await page
    .getByLabel(/e-?mail/i)
    .first()
    .fill(EMAIL);
  await page.getByLabel(/senha/i).first().fill(password);
  await page
    .getByRole("button", { name: /entrar|login|acessar/i })
    .first()
    .click();
  await expect(page).not.toHaveURL(/\/login/, { timeout: 25_000 });

  // Cliente comum tem exatamente um contexto — cliente daquela loja — e
  // `/escolher-contexto` se resolve sozinho quando só há um. A tela passa
  // rápido; esperar aqui não é complacência: se ela PARAR, o timeout falha e o
  // teste mostra que o cliente ficou preso numa escolha de uma opção só.
  await expect(page).not.toHaveURL(/escolher-contexto/, { timeout: 20_000 });
  await page.goto("/app");
}

/** Horário exibido no card do agendamento ("dd/mm/aaaa às HH:mm · R$ ..."). */
async function horarioNoCard(page: Page): Promise<string> {
  const card = page.locator('[data-testid="btn-remarcar"]').first().locator("xpath=../..");
  return (await card.innerText()).replace(/\s+/g, " ").trim();
}

test("o cliente vê o próprio agendamento e as duas ações", async ({ page }) => {
  await entrarComoCliente(page);

  await expect(page.getByRole("heading", { name: /próximos agendamentos/i })).toBeVisible({
    timeout: 20_000,
  });
  // Antes desta missão a lista existia e não oferecia ação nenhuma: quem
  // precisasse mudar de horário tinha que ligar para a loja.
  await expect(page.getByTestId("btn-remarcar").first()).toBeVisible({ timeout: 20_000 });
  await expect(page.getByTestId("btn-cancelar").first()).toBeVisible();
});

test("remarcar move o horário de verdade — e sobrevive ao reload", async ({ page }) => {
  await entrarComoCliente(page);
  await expect(page.getByTestId("btn-remarcar").first()).toBeVisible({ timeout: 20_000 });

  const antes = await horarioNoCard(page);

  await page.getByTestId("btn-remarcar").first().click();
  await expect(page.getByRole("dialog")).toBeVisible();

  // Avança dia a dia até achar um com horário livre. Domingo a loja fecha —
  // "sem horários" ali é a resposta certa, e um teste que fixasse a data
  // falharia uma vez por semana por motivo nenhum. O que NÃO pode acontecer é
  // a semana inteira vir vazia: a loja tem business_hours semeada.
  let iso = "";
  for (let d = 1; d <= 7; d++) {
    const alvo = new Date();
    alvo.setDate(alvo.getDate() + d);
    const candidato = alvo.toISOString().slice(0, 10);
    // Esperar a RESPOSTA, não a tela. Trocar a data e olhar imediatamente lê o
    // resultado do dia ANTERIOR — que já está na tela — e o laço avança sem ter
    // consultado nada. Passava por sorte enquanto a data inicial caía em dia
    // útil; a primeira vez que caiu em domingo, a suíte quebrou sem nada ter
    // mudado no produto.
    const resposta = page.waitForResponse(
      (r) => r.url().includes("_serverFn") && r.request().method() === "POST",
      { timeout: 25_000 },
    );
    await page.getByTestId("input-nova-data").fill(candidato);
    await resposta.catch(() => undefined);

    const grade = page.getByTestId("slots-remarcar");
    const vazio = page.getByTestId("sem-horarios");
    await expect(grade.or(vazio)).toBeVisible({ timeout: 25_000 });
    if (await grade.isVisible()) {
      iso = candidato;
      break;
    }
  }
  expect(iso, "nenhum horário livre em 7 dias numa loja com expediente").not.toBe("");

  const botoes = page.getByTestId("slots-remarcar").getByRole("button");
  expect(await botoes.count()).toBeGreaterThan(0);
  await botoes.first().click();

  await expect(page.getByRole("dialog")).toBeHidden({ timeout: 20_000 });

  // A régua: recarregar e ler de novo. Estado local não conta.
  await page.reload();
  await expect(page.getByTestId("btn-remarcar").first()).toBeVisible({ timeout: 20_000 });
  const depois = await horarioNoCard(page);
  expect(depois).not.toBe(antes);
  expect(depois).toContain(iso.split("-").reverse().join("/"));
});

test("cancelar mostra a política antes de confirmar e some da lista", async ({ page }) => {
  await entrarComoCliente(page);
  await expect(page.getByTestId("btn-cancelar").first()).toBeVisible({ timeout: 20_000 });

  await page.getByTestId("btn-cancelar").first().click();
  await expect(page.getByRole("dialog")).toBeVisible();

  // A loja de teste não tem política cadastrada — o cliente precisa ler isso
  // explicitamente, não deduzir do silêncio. Com política ativa o mesmo lugar
  // mostra percentual e valor (data-testid="aviso-taxa").
  await expect(page.getByTestId("aviso-sem-taxa").or(page.getByTestId("aviso-taxa"))).toBeVisible({
    timeout: 20_000,
  });

  await page.getByTestId("btn-confirmar-cancelamento").click();
  await expect(page.getByRole("dialog")).toBeHidden({ timeout: 20_000 });

  // Cancelado não pode continuar em "Próximos agendamentos": a consulta
  // filtrava só por data e devolvia cancelados junto — o cliente achava que o
  // cancelamento não tinha pego, e a loja recebia quem não ia mais.
  await page.reload();
  await expect(page.getByText(/você não tem agendamentos futuros/i)).toBeVisible({
    timeout: 20_000,
  });
});
