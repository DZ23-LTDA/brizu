/**
 * O endereço segue o número (20261124003513), com o Auth de verdade, em 390 px:
 *   1. a pessoa entra pelo WhatsApp e abre o Perfil;
 *   2. número que já é de outra conta: a frase de sempre, e nenhum código sai;
 *   3. número livre: código errado não troca nada, o certo troca;
 *   4. outra pessoa entra pelo WhatsApp com o número ANTIGO: nasce uma conta vazia, e não a de quem trocou;
 *   5. quem trocou continua dentro, e entra pelo WhatsApp com o número NOVO na mesma conta.
 * O código do WhatsApp vem do registro da Evolution simulada; o do SMS é fixo (GOTRUE_SMS_TEST_OTP: nenhum SMS sai).
 * Rodar só por scripts/e2e/troca-de-numero-banco-local.sh, que troca o Auth do job, confere o banco e devolve o Auth.
 */
import { readFileSync } from "node:fs";

import { expect, test, type Browser, type Page } from "@playwright/test";

import { abrirContexto, conferirAxe, LARGURAS } from "./support/axe";
import { assertMutableE2ETarget, requireE2EEnv } from "./support/safety";
import { contaDaSessao, urlDoSupabase } from "./support/sessao-pela-api";

// o trace guardaria os códigos e as sessões
test.use({ trace: "off", screenshot: "off" });
test.skip(!process.env.E2E_TROCA_NOVO, "roda só por scripts/e2e/troca-de-numero-banco-local.sh");

const FICHA = "Cliente E2E Troca de Numero";

function codigosDoWhatsapp(nacional: string): string[] {
  return readFileSync(requireE2EEnv("EVOLUTION_SIMULADA_LOG"), "utf8")
    .split("\n")
    .filter(Boolean)
    .map((linha) => JSON.parse(linha) as { numero: string; texto?: string })
    .filter((r) => r.numero.replace(/\D/g, "").endsWith(nacional))
    .flatMap((r) => /código de acesso do Brizu é (\d{6})/.exec(r.texto ?? "")?.[1] ?? []);
}

/** Um aparelho novo, de fora a fora pela tela de entrada. */
async function entrarPeloWhatsapp(browser: Browser, nacional: string) {
  const contexto = await abrirContexto(browser, LARGURAS[0], "light");
  const page = await contexto.newPage();
  await page.goto("/login");
  const campo = page.getByLabel("Número do WhatsApp");
  // antes de a página ficar interativa o toque não faz nada
  await expect(async () => {
    await page.getByRole("button", { name: "WhatsApp", exact: true }).click({ timeout: 2_000 });
    await expect(campo).toBeVisible({ timeout: 2_000 });
  }).toPass({ timeout: 60_000 });
  const antes = codigosDoWhatsapp(nacional).length;
  await campo.fill(nacional);
  await page.getByRole("button", { name: "Enviar código" }).click();
  await expect
    .poll(() => codigosDoWhatsapp(nacional).length, { timeout: 30_000 })
    .toBeGreaterThan(antes);
  await page.getByLabel("Código de 6 dígitos").fill(codigosDoWhatsapp(nacional).at(-1) ?? "");
  await page.getByRole("button", { name: "Verificar e acessar" }).click();
  await expect(page).not.toHaveURL(/\/login/, { timeout: 60_000 });
  return { contexto, page, conta: await contaDaSessao(page) };
}

/** A ficha que a pessoa já teria numa loja: sem ficha, o Perfil não mostra o telefone. */
async function darFicha(conta: string, nacional: string) {
  const chave = requireE2EEnv("SUPABASE_SERVICE_ROLE_KEY");
  const r = await fetch(`${urlDoSupabase()}/rest/v1/clients`, {
    method: "POST",
    headers: {
      apikey: chave,
      authorization: `Bearer ${chave}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({
      shop_id: requireE2EEnv("E2E_TROCA_LOJA"),
      name: FICHA,
      phone: nacional,
      auth_user_id: conta,
    }),
  });
  if (!r.ok) throw new Error(`a ficha de teste não foi criada (status ${r.status})`);
}

const soNumeros = (page: Page) =>
  page
    .getByLabel("Telefone", { exact: true })
    .inputValue()
    .then((v) => v.replace(/\D/g, ""));

test("quem troca de número leva a conta, e o número antigo começa outra", async ({ browser }) => {
  test.setTimeout(300_000);
  assertMutableE2ETarget("troca de número");
  const antigo = requireE2EEnv("E2E_TROCA_ANTIGO");
  const novo = requireE2EEnv("E2E_TROCA_NOVO");

  const dela = await entrarPeloWhatsapp(browser, antigo);
  await darFicha(dela.conta, antigo);
  await dela.page.goto("/app/perfil");
  await expect(dela.page.getByLabel("Nome", { exact: true })).toHaveValue(FICHA, {
    timeout: 60_000,
  });

  await dela.page.getByRole("button", { name: "Trocar telefone" }).click();
  const janela = dela.page.getByRole("dialog");
  await janela.getByLabel("Número novo").fill(requireE2EEnv("E2E_TROCA_OCUPADO"));
  await janela.getByRole("button", { name: "Enviar código" }).click();
  await expect(janela.getByRole("alert")).toContainText("Não foi possível usar este número");
  await expect(janela.getByLabel("Código do SMS")).toHaveCount(0);
  await conferirAxe(dela.page, "troca de número recusada");

  await janela.getByLabel("Número novo").fill(novo);
  await janela.getByRole("button", { name: "Enviar código" }).click();
  await janela.getByLabel("Código do SMS").fill("000000");
  await janela.getByRole("button", { name: "Confirmar" }).click();
  await expect(janela.getByRole("alert")).toBeVisible();
  expect(await soNumeros(dela.page)).toBe(antigo);
  await janela.getByLabel("Código do SMS").fill(requireE2EEnv("E2E_TROCA_CODIGO"));
  await janela.getByRole("button", { name: "Confirmar" }).click();
  await expect(janela).toBeHidden({ timeout: 30_000 });
  await expect.poll(() => soNumeros(dela.page), { timeout: 30_000 }).toBe(novo);

  // o ataque: quem recebeu o número antigo da operadora
  const outra = await entrarPeloWhatsapp(browser, antigo);
  expect(outra.conta, "o número antigo não pode abrir a conta de quem trocou").not.toBe(dela.conta);
  await outra.page.goto("/app/perfil");
  await expect(outra.page.getByText("Nenhum cadastro de cliente vinculado")).toBeVisible({
    timeout: 60_000,
  });
  await expect(outra.page.getByText(FICHA)).toHaveCount(0);

  await dela.page.reload();
  await expect.poll(() => soNumeros(dela.page), { timeout: 60_000 }).toBe(novo);
  const deNovo = await entrarPeloWhatsapp(browser, novo);
  expect(deNovo.conta, "o número novo abre a mesma conta").toBe(dela.conta);

  for (const c of [dela, outra, deNovo]) await c.contexto.close();
});
