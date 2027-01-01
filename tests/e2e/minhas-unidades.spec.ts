/**
 * PLANO-BRIZU 1.231, no navegador: a dona abre Relatórios → Minhas unidades, vê a unidade dela e o
 * total somados pelo banco, lê que cada unidade paga o próprio plano e chega ao cadastro de outra.
 *
 * Roda por scripts/e2e/agendamento-banco-local.sh, com a semente e a dona de teste.
 */
import { abrirContexto, carregarTela, conferirAxe, TEMAS } from "./support/axe";
import { expect, test } from "./support/equipe-de-teste";
import { LARGURAS_DA_PASSADA, medirTela } from "./support/medidas-de-tela";

const celular = LARGURAS_DA_PASSADA[0]!;

test("minhas unidades: soma, aviso do plano e cadastro de outra", async ({
  browser,
  sessaoDaDona,
}) => {
  test.setTimeout(180_000);
  const ctx = await abrirContexto(browser, celular, TEMAS[0]!, { storageState: sessaoDaDona });
  try {
    const page = await ctx.newPage();
    await carregarTela(page, "/admin/relatorios", /^Relatórios/, TEMAS[0]!);
    await page.getByRole("tab", { name: "Minhas unidades" }).click();

    const tabela = page.getByRole("table");
    await expect(tabela.getByRole("columnheader", { name: "Unidade" })).toBeVisible();
    await expect(tabela.getByRole("rowheader", { name: "Total", exact: true })).toBeVisible();
    await expect(page.getByRole("main")).not.toContainText("Não entrou na soma");
    await expect(
      page.getByText("Cada unidade paga o próprio plano. O teste grátis é um por pessoa."),
    ).toBeVisible();
    await conferirAxe(page, "minhas unidades celular");
    // a tabela rola dentro do cartão; a página não
    expect((await medirTela(page, celular.celular)).estouro).toBeNull();

    await page.getByRole("link", { name: "Cadastrar outra unidade" }).click();
    await expect(page).toHaveURL(/\/comecar\?nova=1/);
    await expect(page.getByRole("heading", { name: "Cadastrar outra unidade" })).toBeVisible();
    await expect(page.getByRole("note").first()).toContainText(
      "Cada unidade paga o próprio plano.",
    );
  } finally {
    await ctx.close();
  }
});
