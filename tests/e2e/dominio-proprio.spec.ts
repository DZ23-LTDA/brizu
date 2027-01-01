/**
 * PLANO-BRIZU 1.232, no app de verdade: o domínio conferido leva à página da loja com 302, e um
 * X-Forwarded-Host forjado direto no app não redireciona nem escolhe destino.
 *
 * Roda por scripts/e2e/agendamento-banco-local.sh, que confere o domínio da loja A no banco.
 */
import { expect, test } from "@playwright/test";

const DOMINIO = "loja-a.e2e-prova.com";
const slug = process.env.E2E_BOOK_SLUG ?? "ci-semente-loja-a";

test("domínio da loja: 302 para a página dela, só com o Host verdadeiro", async ({ request }) => {
  test.setTimeout(100_000);
  const abrir = () =>
    request.get("/qualquer?utm_source=cartao&token=abc", {
      headers: { host: DOMINIO },
      maxRedirects: 0,
    });
  // o app guarda a lista de domínios por um minuto: pode tê-la lido antes de este entrar
  await expect.poll(async () => (await abrir()).status(), { timeout: 75_000 }).toBe(302);
  const doDominio = await abrir();
  expect(doDominio.headers()["location"]).toBe(`https://brizu.com.br/${slug}?utm_source=cartao`);

  const agendar = await request.get("/agendar", { headers: { host: DOMINIO }, maxRedirects: 0 });
  expect(agendar.headers()["location"]).toBe(`https://brizu.com.br/agendar/${slug}`);

  const forjado = await request.get("/", {
    headers: { "x-forwarded-host": DOMINIO },
    maxRedirects: 0,
  });
  expect(forjado.status()).toBe(200);
});
