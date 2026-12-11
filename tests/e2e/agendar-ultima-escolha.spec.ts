import { test, expect, type Request } from "@playwright/test";
import { diaAlvo, diasAte, LOJA, PROFISSIONAL, SERVICO } from "./support/agendamento";

// precisa da loja da fixture: scripts/e2e/agendamento-banco-local.sh (PC e CI)
test.skip(!process.env.E2E_BOOK_TOKEN, "sem a fixture do agendamento");

/**
 * A última escolha de serviço prevalece, no celular. A lista vem no HTML do
 * servidor e o primeiro toque já tem os profissionais; depois do "Voltar" a
 * consulta é a do navegador: a primeira só responde (com dados de mentira, ou erro) depois que a pessoa já
 * tocou de novo no serviço e escolheu profissional, dia e hora. Não reserva.
 */ for (const atrasada of ["sucesso", "erro"] as const) {
  test(`celular: ${atrasada} atrasado do serviço anterior não desfaz a escolha`, async ({
    page,
  }) => {
    test.setTimeout(120_000);
    await page.setViewportSize({ width: 390, height: 844 });
    let soltar = () => {};
    const espera = new Promise<void>((ok) => (soltar = ok));
    let presa: Request | undefined;
    await page.route("**/rest/v1/rpc/list_public_booking_professionals*", async (rota) => {
      if (presa) return rota.continue();
      presa = rota.request();
      await espera;
      await rota.fulfill(
        atrasada === "erro"
          ? { status: 500, json: { message: "fora do ar" } }
          : {
              status: 200,
              json: [{ id: "00000000-0000-4000-8000-00000000a7a5", name: "Profissional atrasado" }],
            },
      );
    });
    await page.goto(`/agendar/${LOJA}`);
    await page.getByText(SERVICO).first().click();
    await page.getByRole("button", { name: /voltar/i }).click();
    // o nome do serviço também aparece no resumo: o toque é no botão da lista
    const servico = page.getByRole("button", { name: new RegExp(SERVICO) });
    await servico.click();
    await expect.poll(() => !!presa).toBe(true);
    await servico.click();
    await page.getByText(PROFISSIONAL).first().click();
    await page
      .getByRole("heading", { name: /escolha a data/i })
      .locator("..")
      .getByRole("button")
      .nth(diasAte(diaAlvo()))
      .click();
    const hora = process.env.E2E_HORA_LIVRE ?? "10:30";
    await page.getByRole("button", { name: hora, exact: true }).click();
    const resumo = page.getByRole("heading", { name: /resumo do agendamento/i });
    await expect(resumo).toBeVisible();

    const chegou = page.waitForResponse((r) => r.request() === presa);
    soltar();
    await chegou;
    await page.waitForTimeout(500);
    await expect(resumo).toBeVisible();
    await expect(page.getByText(/profissional atrasado/i)).toHaveCount(0);
    await expect(page.getByText(/não foi possível carregar os profissionais/i)).toHaveCount(0);

    // recarregar mantém a escolha (o rascunho é do serviço certo)
    await page.reload();
    await expect(page.getByText(SERVICO).first()).toBeVisible({ timeout: 30_000 });
    await expect(page.getByText(hora).first()).toBeVisible();
    await expect(page.getByText(/profissional atrasado/i)).toHaveCount(0);
  });
}

/**
 * TEC-23 no celular: enquanto o envio espera resposta não dá para sair pelo
 * "Voltar"; no conflito, volta aos horários do mesmo dia com os dados digitados.
 * A resposta do envio é de mentira: nada é reservado.
 */
test("celular: envio em curso segura o Voltar e o conflito mantém os dados", async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 390, height: 844 });
  let soltar = () => {};
  const espera = new Promise<void>((ok) => (soltar = ok));
  await page.route("**/api/public/booking", async (rota) => {
    await espera;
    await rota.fulfill({ status: 409, json: { code: "BOOKING_CONFLICT" } });
  });

  await page.goto(`/agendar/${LOJA}`);
  await page.getByText(SERVICO).first().click();
  await page.getByText(PROFISSIONAL).first().click();
  await page
    .getByRole("heading", { name: /escolha a data/i })
    .locator("..")
    .getByRole("button")
    .nth(diasAte(diaAlvo()))
    .click();
  const hora = process.env.E2E_HORA_LIVRE ?? "10:30";
  await page.getByRole("button", { name: hora, exact: true }).click();
  await page.getByRole("button", { name: /continuar para confirmação/i }).click();
  await page.getByLabel(/^nome$/i).fill("Cliente E2E espera");
  await page.getByLabel(/^telefone$/i).fill("61988887777");
  await page.getByRole("button", { name: /finalizar agendamento/i }).click();

  await expect(page.getByText("Confirmando agendamento…")).toBeVisible();
  await expect(page.getByRole("button", { name: /voltar/i })).toBeDisabled();
  soltar();
  await expect(page.getByTestId("aviso-horario-ocupado")).toBeVisible();
  await expect(page.getByTestId("aviso-horario-ocupado")).toBeFocused();
  await page.getByRole("button", { name: hora, exact: true }).click();
  await page.getByRole("button", { name: /continuar para confirmação/i }).click();
  await expect(page.getByLabel(/^nome$/i)).toHaveValue("Cliente E2E espera");
});
