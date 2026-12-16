/**
 * Aviso de erro no painel: o retângulo do aviso fica ABAIXO do cabeçalho fixo, a 390 e a
 * 1280 px, nos dois temas. O erro é real no produto (o clique em "Salvar tudo" de
 * Configurações chama o servidor); só a resposta do PATCH em `shops` é simulada, com 500
 * (page.route), para o aviso de erro aparecer sem depender do banco.
 *
 * Entra pela API (sessaoPelaApi), sem tela de login. Precisa de E2E_DONA_EMAIL,
 * E2E_DONA_SENHA, E2E_LOJA_ID, E2E_SUPABASE_URL e a chave pública (ver support/sessao-pela-api).
 */
import { expect, test } from "@playwright/test";

import { requireE2EEnv, assertMutableE2ETarget } from "./support/safety";
import { abrirContexto, LARGURAS, TEMAS } from "./support/axe";
import {
  chaveDaSessao,
  sessaoPelaApi,
  urlDoSupabase,
  valorDaSessao,
} from "./support/sessao-pela-api";

const CONTEXTO_CHAVE = "dz23.active_context_key";

test.describe("aviso de erro no painel fica abaixo do cabeçalho", () => {
  for (const tema of TEMAS) {
    for (const largura of LARGURAS) {
      test(`${tema}, ${largura.nome}: aviso de erro não cruza o cabeçalho`, async ({ browser }) => {
        test.setTimeout(180_000);
        assertMutableE2ETarget("aviso de erro no painel");
        const sessao = await sessaoPelaApi(
          requireE2EEnv("E2E_DONA_EMAIL"),
          requireE2EEnv("E2E_DONA_SENHA"),
        );
        const loja = requireE2EEnv("E2E_LOJA_ID");
        const ctx = await abrirContexto(browser, largura, tema);
        try {
          // a sessão entra no mesmo lugar em que o supabase-js do app a guarda
          await ctx.addInitScript(
            ({ chave, valor, contexto, contextoChave }) => {
              localStorage.setItem(chave, valor);
              localStorage.setItem(contextoChave, contexto);
            },
            {
              chave: chaveDaSessao(urlDoSupabase()),
              valor: valorDaSessao(sessao),
              contexto: `admin:owner:${loja}`,
              contextoChave: CONTEXTO_CHAVE,
            },
          );
          const page = await ctx.newPage();
          // o caminho do produto é o real; só o PATCH que grava a loja volta com erro
          await page.route("**/rest/v1/shops**", (rota) =>
            rota.request().method() === "PATCH"
              ? rota.fulfill({
                  status: 500,
                  contentType: "application/json",
                  body: JSON.stringify({
                    code: "PGRST500",
                    message: "falha simulada pelo teste",
                    details: null,
                    hint: null,
                  }),
                })
              : rota.continue(),
          );

          await page.goto("/admin/configuracoes", { waitUntil: "domcontentloaded" });
          await expect(page.locator("html")).toHaveAttribute("data-theme", tema);
          // o botão só aparece com a loja carregada; sem spinner-check (há carregamentos que ficam ativos)
          await expect(page.getByRole("button", { name: "Salvar tudo" })).toBeVisible({
            timeout: 90_000,
          });
          // o aviso CRÍTICO da semente fica no canto superior direito e cobre o botão no
          // desktop: o clique vai pelo DOM (o mesmo onClick do React), sem teste de cobertura
          await page.getByRole("button", { name: "Salvar tudo" }).dispatchEvent("click");

          // o aviso de erro do salvamento (o CRÍTICO da semente não conta)
          const aviso = page
            .locator("[data-sonner-toast][data-type='error']")
            .filter({ hasNotText: "CRÍTICO" })
            .first();
          await expect(aviso).toBeVisible({ timeout: 15_000 });
          // o cabeçalho fixo do painel (o único sticky no topo)
          const cabecalho = page.locator("header.sticky").first();
          await expect(cabecalho).toBeVisible();

          const [caixaAviso, caixaCabecalho] = await Promise.all([
            aviso.boundingBox(),
            cabecalho.boundingBox(),
          ]);
          expect(caixaAviso, "o aviso tem caixa na tela").not.toBeNull();
          expect(caixaCabecalho, "o cabeçalho tem caixa na tela").not.toBeNull();
          const fimDoCabecalho = caixaCabecalho!.y + caixaCabecalho!.height;
          expect(
            caixaAviso!.y,
            `${largura.nome} px ${tema}: o topo do aviso (${caixaAviso!.y}) está acima do fim do cabeçalho (${fimDoCabecalho})`,
          ).toBeGreaterThanOrEqual(fimDoCabecalho);
        } finally {
          await ctx.close();
        }
      });
    }
  }
});
