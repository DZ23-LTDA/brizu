import { expect, type Page } from "@playwright/test";

/** O que os specs do agendamento público compartilham: a loja da fixture e a data-alvo. */

export const LOJA = process.env.E2E_BOOK_SLUG ?? "ci-semente-loja-a";
export const SERVICO = new RegExp(process.env.E2E_BOOK_SERVICE ?? "Corte da semente", "i");
export const PROFISSIONAL = new RegExp(
  process.env.E2E_BOOK_PROFESSIONAL ?? "CI Semente Barbearia A \\(dona\\)",
  "i",
);

/** Hoje no fuso da loja, "AAAA-MM-DD". */
export function hojeNaLoja(): string {
  return new Date().toLocaleDateString("en-CA", { timeZone: "America/Sao_Paulo" });
}

/** Data-alvo do executor (E2E_DIA, calculada uma vez); à mão, hoje + 2. */
export function diaAlvo(): string {
  const dia = process.env.E2E_DIA;
  if (dia) return dia;
  const [a, m, d] = hojeNaLoja().split("-").map(Number);
  return new Date(Date.UTC(a, m - 1, d + 2)).toISOString().slice(0, 10);
}

/** Dias entre hoje (na loja, AGORA) e a data: o índice do botão na lista de datas. */
export function diasAte(dia: string): number {
  return Math.round(
    (Date.parse(`${dia}T00:00:00Z`) - Date.parse(`${hojeNaLoja()}T00:00:00Z`)) / 86_400_000,
  );
}

/**
 * No /agendar, escolhe a data na lista de dias (que começa hoje no fuso da loja) e
 * confere que o passo do horário mostra essa data; se a virada do dia desalinhou a
 * lista, troca a data e tenta de novo (até 3 vezes).
 */
export async function escolherDiaNoAgendar(page: Page, dia: string) {
  const titulo = page.getByRole("heading", { name: /escolha a data/i });
  await expect(titulo).toBeVisible({ timeout: 30_000 });
  const meioDia = new Date(`${dia}T12:00:00Z`);
  const partes = (opcoes: Intl.DateTimeFormatOptions) =>
    meioDia.toLocaleDateString("pt-BR", { ...opcoes, timeZone: "UTC" });
  const esperada = `${partes({ weekday: "long" })}, ${Number(dia.slice(8, 10))} de ${partes({ month: "long" })}`;
  const tituloDoHorario = page.getByRole("heading", { name: /escolha o horário/i });
  const dataDoPasso = tituloDoHorario.locator("..").locator("p").first();
  for (let tentativa = 0; ; tentativa += 1) {
    const indice = diasAte(dia);
    expect(indice, `a data ${dia} tem de estar entre amanhã e hoje + 12`).toBeGreaterThan(0);
    await titulo.locator("..").getByRole("button").nth(indice).click();
    await expect(tituloDoHorario).toBeVisible();
    const certa = await expect(dataDoPasso)
      .toHaveText(esperada, { timeout: 10_000 })
      .then(() => true)
      .catch(() => false);
    if (certa) return;
    // a virada do dia desalinhou a lista: troca a data e mede de novo
    expect(tentativa, `a tela não mostrou ${dia} depois de escolher a data`).toBeLessThan(2);
    await page.getByRole("button", { name: /trocar data/i }).click();
  }
}
