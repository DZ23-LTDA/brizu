import { test, expect } from "@playwright/test";
import { assertMutableE2ETarget, requireE2EEnv } from "./support/safety";
import { navegadorLogado } from "./support/equipe-de-teste";
import { chavePublica, sessaoPelaApi, urlDoSupabase } from "./support/sessao-pela-api";

/**
 * Profissional (jornada J4 do G0-E2E), no navegador real: o profissional A vê na
 * "Minha agenda" só o próprio agendamento e em "Minhas comissões" só as próprias;
 * pela API, com a sessão dele, o agendamento e a comissão do colega B não vêm; ele
 * conclui o atendimento e a comissão de R$ 20,00 (40% de R$ 50) aparece na tela. O
 * executor confere no banco o atendimento concluído com a comissão do A, e o
 * agendamento e a comissão do B intactos.
 *
 * Fixture: tests/e2e/fixtures/profissional-isolado.sql. Executor:
 * scripts/e2e/profissional-isolado-banco-local.sh.
 */

// sem trace nem captura de tela: o login digita a senha e as chamadas seguintes levam
// o token de sessão; um trace guardaria os dois
test.use({ trace: "off", screenshot: "off" });

test.skip(
  !process.env.E2E_PROF_TOKEN,
  "roda só por scripts/e2e/profissional-isolado-banco-local.sh",
);
test.beforeEach(() => {
  test.skip(test.info().project.name !== "desktop-chromium", "um fluxo só, no desktop");
});

const TOKEN = process.env.E2E_PROF_TOKEN ?? "";
const LOJA = `CI E2E Profissional ${TOKEN}`;
const EMAIL = "e2e-prof-a@teste.invalid";
const PROF_B = "e3a00000-0000-4000-8000-0000000000b1";

test.beforeAll(() => {
  assertMutableE2ETarget("profissional: agenda e comissões isoladas");
  requireE2EEnv("E2E_PROF_TOKEN");
  requireE2EEnv("E2E_PROF_SENHA");
});

test("o profissional só vê o que é dele e o atendimento concluído vira comissão", async ({
  browser,
}) => {
  test.setTimeout(240_000);
  const senha = requireE2EEnv("E2E_PROF_SENHA");

  // pela API, com a sessão do A: nada do colega vem (a RLS, não o filtro da tela)
  const sessao = await sessaoPelaApi(EMAIL, senha);
  for (const tabela of ["appointments", "commissions"]) {
    const resposta = await fetch(
      `${urlDoSupabase()}/rest/v1/${tabela}?professional_id=eq.${PROF_B}&select=id`,
      { headers: { apikey: chavePublica(), authorization: `Bearer ${sessao.access_token}` } },
    );
    expect(resposta.status, `${tabela} do colega`).toBe(200);
    expect(await resposta.json(), `${tabela} do colega`).toEqual([]);
  }

  const { contexto, page } = await navegadorLogado(browser, {
    email: EMAIL,
    senha,
    contexto: new RegExp(`${LOJA} \\(Profissional\\)`),
  });
  try {
    // a agenda: o meu cliente, não o do colega
    await page.goto("/professional/agenda");
    await expect(page.getByRole("heading", { name: "Minha agenda" })).toBeVisible({
      timeout: 60_000,
    });
    await expect(page.getByText("Cliente E2E Meu").first()).toBeVisible({ timeout: 30_000 });
    await expect(page.getByText("Cliente E2E Do Colega")).toHaveCount(0);

    // as comissões: nenhuma ainda, e a do colega (R$ 33,33) não aparece
    await page.goto("/professional/comissoes");
    await expect(page.getByRole("heading", { name: "Minhas comissões" })).toBeVisible({
      timeout: 60_000,
    });
    await expect(page.getByText(/R\$\s*33,33(?!\d)/)).toHaveCount(0);
    await expect(page.getByText(/R\$\s*20,00(?!\d)/)).toHaveCount(0);

    // conclui o atendimento das 10:00
    await page.goto("/professional/agenda");
    // o atendimento está confirmado: Chegou em destaque e Concluir no "⋯" (barbeiro sozinho, sem etapa a mais)
    await page.getByRole("button", { name: "Mais ações de Cliente E2E Meu às 10:00" }).click();
    await page.getByRole("menuitem", { name: "Concluir" }).click();
    await expect(
      page.getByText(/^Atendimento concluído com \d+ baixa\(s\) de insumo\.$/).first(),
    ).toBeVisible({
      timeout: 30_000,
    });
    await expect(
      page.getByRole("button", { name: "Mais ações de Cliente E2E Meu às 10:00" }),
    ).toHaveCount(0, { timeout: 30_000 });

    // a comissão do atendimento aparece; a do colega continua fora
    await page.goto("/professional/comissoes");
    await expect(page.getByText(/R\$\s*20,00(?!\d)/).first()).toBeVisible({ timeout: 30_000 });
    await expect(page.getByText(/R\$\s*33,33(?!\d)/)).toHaveCount(0);
  } finally {
    await contexto.close();
  }
});
