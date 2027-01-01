/**
 * O endereço segue o número (20261124003513), com o Auth de verdade, em 390 px:
 *   1. a pessoa entra pelo WhatsApp e abre o Perfil;
 *   2. a conta acabou de provar o número: por 30 s nada de telefone novo (20261124003593), e a tela manda esperar;
 *      depois, número que já é de outra conta: a frase de sempre, e nenhum código sai;
 *   3. número livre: código errado não troca nada, o certo troca;
 *   4. outra pessoa entra pelo WhatsApp com o número ANTIGO: nasce uma conta vazia, e não a de quem trocou;
 *   5. quem trocou continua dentro, e entra pelo WhatsApp com o número NOVO na mesma conta.
 * O código do WhatsApp vem do registro da Evolution simulada; o do SMS é fixo (GOTRUE_SMS_TEST_OTP: nenhum SMS sai).
 * Rodar só por scripts/e2e/troca-de-numero-banco-local.sh, que troca o Auth do job, confere o banco e devolve o Auth.
 */
import { expect, test, type Page } from "@playwright/test";

import { conferirAxe } from "./support/axe";
import { entrarPeloWhatsapp } from "./support/entrada-pelo-whatsapp";
import { assertMutableE2ETarget, requireE2EEnv } from "./support/safety";
import { urlDoSupabase } from "./support/sessao-pela-api";

// o trace guardaria os códigos e as sessões
test.use({ trace: "off", screenshot: "off" });
test.skip(!process.env.E2E_TROCA_NOVO, "roda só por scripts/e2e/troca-de-numero-banco-local.sh");

const FICHA = "Cliente E2E Troca de Numero";
const FECHADA_MS = 30_000;
const AGUARDE = "Aguarde meio minuto e tente de novo.";
const NAO_PODE = "Não foi possível usar este número";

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
  // enquanto a conta está fechada, todo pedido só ouve "aguarde"; o primeiro que passa vem depois dos 30 s
  const aviso = janela.getByRole("alert");
  const avisos: string[] = [];
  const pedir = async () => {
    await janela.getByRole("button", { name: "Enviar código" }).click();
    await expect(aviso).toBeVisible();
    avisos.push((await aviso.textContent()) ?? "");
    return avisos.at(-1);
  };
  // de meio em meio segundo: uma janela mais curta que 30 s não se esconde entre dois pedidos
  await expect.poll(pedir, { timeout: 90_000, intervals: [500] }).toContain(NAO_PODE);
  expect(
    Date.now() - dela.provaDesde,
    "a conta recém-provada ficou fechada por 30 s",
  ).toBeGreaterThanOrEqual(FECHADA_MS);
  // sem nenhum "aguarde" o teste não viu a conta fechada: reprova, mesmo que a demora tenha sido dele
  expect([...new Set(avisos.slice(0, -1))], "avisos com a conta fechada").toEqual([AGUARDE]);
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
