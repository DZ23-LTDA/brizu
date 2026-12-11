import { test, expect } from "@playwright/test";
import { diaAlvo, diasAte, LOJA, PROFISSIONAL, SERVICO } from "./support/agendamento";

// precisa da loja da fixture: scripts/e2e/agendamento-banco-local.sh (PC e CI)
test.skip(!process.env.E2E_BOOK_TOKEN, "sem a fixture do agendamento");

/**
 * A última escolha de serviço prevalece, no celular. O serviço A é de mentira
 * (acrescentado à lista no navegador) e a consulta dele só responde depois que a
 * pessoa já escolheu o serviço real, o profissional, o dia e a hora. Não reserva.
 */
for (const atrasada of ["sucesso", "erro"] as const) {
  test(`celular: ${atrasada} atrasado do serviço anterior não desfaz a escolha`, async ({
    page,
  }) => {
    test.setTimeout(120_000);
    await page.setViewportSize({ width: 390, height: 844 });
    const falso = "00000000-0000-4000-8000-00000000a7a5";
    await page.route("**/rest/v1/public_services*", async (rota) => {
      const resposta = await rota.fetch();
      const lista = (await resposta.json()) as Record<string, unknown>[];
      await rota.fulfill({
        response: resposta,
        json: [...lista, { ...lista[0], id: falso, name: "Serviço atrasado", price: 999 }],
      });
    });
    let soltar = () => {};
    const espera = new Promise<void>((ok) => (soltar = ok));
    await page.route("**/rest/v1/rpc/list_public_booking_professionals*", async (rota) => {
      if (!rota.request().postData()?.includes(falso)) return rota.continue();
      await espera;
      await rota.fulfill(
        atrasada === "erro"
          ? { status: 500, json: { message: "fora do ar" } }
          : { status: 200, json: [{ id: falso, name: "Profissional atrasado" }] },
      );
    });

    await page.goto(`/agendar/${LOJA}`);
    await page.getByText("Serviço atrasado").click();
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
    const resumo = page.getByRole("heading", { name: /resumo do agendamento/i });
    await expect(resumo).toBeVisible();

    const chegou = page.waitForResponse((r) => r.request().postData()?.includes(falso) === true);
    soltar();
    await chegou;
    await page.waitForTimeout(500);
    await expect(resumo).toBeVisible();
    await expect(page.getByText(/profissional atrasado|serviço atrasado/i)).toHaveCount(0);
    await expect(page.getByText(/não foi possível carregar os profissionais/i)).toHaveCount(0);

    // recarregar mantém a escolha (o rascunho é do serviço certo)
    await page.reload();
    await expect(page.getByText(SERVICO).first()).toBeVisible({ timeout: 30_000 });
    await expect(page.getByText(hora).first()).toBeVisible();
    await expect(page.getByText(/profissional atrasado/i)).toHaveCount(0);
  });
}
