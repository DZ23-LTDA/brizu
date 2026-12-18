import { expect, type Page } from "@playwright/test";

/**
 * Abre uma aba da Agenda e espera ela ficar selecionada. Antes de a página
 * hidratar o clique na aba não faz nada (o HTML do servidor já está na tela), e
 * no celular a Agenda abre na Lista: sem esta espera o teste seguia na aba errada.
 * Repete o clique até a aba ficar selecionada.
 */
export async function abrirAbaDaAgenda(page: Page, nome: string): Promise<void> {
  const aba = page.getByRole("tab", { name: nome, exact: true });
  await expect(async () => {
    await aba.click({ timeout: 5_000 });
    await expect(aba).toHaveAttribute("aria-selected", "true", { timeout: 2_000 });
  }).toPass({ timeout: 30_000 });
}

/**
 * No celular a Agenda abre na Lista e o Dia mostra UMA coluna, a do seletor de
 * profissional (campo nativo "Profissional", que só existe a 767 px ou menos e
 * com dois ou mais profissionais). Escolhe nele o primeiro profissional cujo dia
 * tem o testid pedido; sem seletor (desktop ou um só profissional), não faz nada.
 */
export async function profissionalComCartao(page: Page, testid: string): Promise<void> {
  // o seletor só existe no celular; chega junto com a lista de profissionais, então espera
  if ((page.viewportSize()?.width ?? Infinity) > 767) return;
  const seletor = page.getByRole("combobox", { name: "Profissional", exact: true });
  const aparece = await seletor
    .waitFor({ state: "visible", timeout: 10_000 })
    .then(() => true)
    .catch(() => false);
  if (!aparece) return; // um só profissional: a coluna única já é a dele
  // por valor, não por texto: dois profissionais com o mesmo nome não confundem a varredura
  const valores = await seletor
    .locator("option")
    .evaluateAll((opcoes) => opcoes.map((o) => (o as HTMLOptionElement).value).filter(Boolean));
  for (const valor of valores) {
    await seletor.selectOption({ value: valor });
    const achou = await page
      .getByTestId(testid)
      .first()
      .waitFor({ state: "visible", timeout: 3_000 })
      .then(() => true)
      .catch(() => false);
    if (achou) return;
  }
  throw new Error(`nenhum profissional do seletor tem "${testid}" neste dia`);
}
