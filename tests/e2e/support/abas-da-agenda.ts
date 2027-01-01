import { expect, type Page } from "@playwright/test";

/**
 * Abre uma aba da Agenda e espera ela ficar selecionada: UM toque só, sem repetir. A Agenda
 * decide "Lista" (celular) só depois da hidratação e respeita a aba que a pessoa já tocou
 * (tests/dom/agenda-no-celular.test.tsx); se o toque não pega, o teste deve falhar e mostrar o bug.
 */
export async function abrirAbaDaAgenda(page: Page, nome: string): Promise<void> {
  const aba = page.getByRole("tab", { name: nome, exact: true });
  await aba.click({ timeout: 30_000 });
  await expect(aba).toHaveAttribute("aria-selected", "true", { timeout: 10_000 });
  // dá tempo de um efeito tardio (hidratação) desfazer o toque: a aba segue selecionada
  await page.waitForTimeout(1_500);
  await expect(aba).toHaveAttribute("aria-selected", "true");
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
