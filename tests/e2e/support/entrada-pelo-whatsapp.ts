/** Entrada pelo WhatsApp, com o Auth de verdade. O código vem do registro da Evolution simulada (EVOLUTION_SIMULADA_LOG). */
import { readFileSync } from "node:fs";

import { expect, type Browser } from "@playwright/test";

import { abrirContexto, LARGURAS, type Tema } from "./axe";
import { requireE2EEnv } from "./safety";
import { contaDaSessao } from "./sessao-pela-api";

function codigosDoWhatsapp(nacional: string): string[] {
  return readFileSync(requireE2EEnv("EVOLUTION_SIMULADA_LOG"), "utf8")
    .split("\n")
    .filter(Boolean)
    .map((linha) => JSON.parse(linha) as { numero: string; texto?: string })
    .filter((r) => r.numero.replace(/\D/g, "").endsWith(nacional))
    .flatMap((r) => /código de acesso do Brizu é (\d{6})/.exec(r.texto ?? "")?.[1] ?? []);
}

/** Um aparelho novo, de fora a fora pela tela de entrada. */
export async function entrarPeloWhatsapp(browser: Browser, nacional: string, tema: Tema = "light") {
  const contexto = await abrirContexto(browser, LARGURAS[0], tema);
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
  // o banco grava a prova do número depois deste instante, nunca antes
  const provaDesde = Date.now();
  await page.getByRole("button", { name: "Verificar e acessar" }).click();
  await expect(page).not.toHaveURL(/\/login/, { timeout: 60_000 });
  return { contexto, page, provaDesde, conta: await contaDaSessao(page) };
}
