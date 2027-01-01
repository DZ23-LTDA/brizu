import { test, expect } from "@playwright/test";

/**
 * Fluxos públicos, contra um Supabase de ensaio com o schema final.
 *
 * O que estes testes existem para pegar: tela que renderiza sem os dados,
 * página que diz "não encontrado" para conteúdo que existe, e erro de leitura
 * apresentado ao visitante como "não há nada aqui". Por isso as asserções são
 * sobre CONTEÚDO VINDO DO BANCO, e não sobre o status HTTP.
 */

const LOJA = process.env.E2E_SHOP_SLUG ?? "qa-fase110-base";
const NOME_LOJA = process.env.E2E_SHOP_NAME ?? "QA-Fase110 Base";
// a loja da semente do CI fica fora dos buscadores (seo_indexable = false): rode com E2E_SHOP_INDEXAVEL=0
const LOJA_INDEXAVEL = process.env.E2E_SHOP_INDEXAVEL !== "0";

test("@smoke home pública carrega e mostra a marca", async ({ page }) => {
  const res = await page.goto("/");
  expect(res?.ok()).toBeTruthy();
  await expect(page).toHaveTitle(/Brizu/i);
});

test("página da loja renderiza o nome vindo do banco", async ({ page }) => {
  const res = await page.goto(`/${LOJA}`);
  expect(res?.status(), "loja publicada no marketplace deve responder 200").toBe(200);

  // O título é montado no servidor a partir da view `marketplace_shops`.
  // Se o loader falhar, a rota lança notFound() e isto quebra — que é o ponto.
  await expect(page).toHaveTitle(new RegExp(NOME_LOJA, "i"));
  await expect(page.getByText(NOME_LOJA).first()).toBeVisible();
});

test("loja inexistente devolve 404 de verdade", async ({ page }) => {
  const res = await page.goto("/loja-que-nao-existe-xyz");
  expect(res?.status()).toBe(404);
});

test("agendamento público lista serviços reais do catálogo", async ({ page }) => {
  await page.goto(`/agendar/${LOJA}`);
  // A página busca em `public_services`/`public_professionals` — as views que a
  // migration 234 tornou a única porta anônima. Se os grants quebrarem, aqui
  // aparece vazio ou erro, não uma lista.
  await expect(page.locator("body")).toBeVisible();
  await expect(page.getByText(/barbearia não encontrada/i)).toHaveCount(0);
  await expect(page.getByText(/agendamento indisponível/i)).toHaveCount(0);
  const serviceStep = page.getByRole("heading", { name: /escolha o serviço/i });
  await expect(serviceStep).toBeVisible({ timeout: 20_000 });
  await expect(serviceStep.locator("..").getByRole("button").first()).toBeVisible();
});

test("agendamento público chega aos horários e ao formulário sem criar reserva", async ({
  page,
}) => {
  await page.goto(`/agendar/${LOJA}`);
  const serviceStep = page.getByRole("heading", { name: /escolha o serviço/i });
  await expect(serviceStep).toBeVisible({ timeout: 20_000 });
  await serviceStep.locator("..").getByRole("button").first().click();

  const professionalStep = page.getByRole("heading", { name: /escolha o profissional/i });
  const dateStep = page.getByRole("heading", { name: /escolha a data/i });
  await expect(professionalStep.or(dateStep)).toBeVisible();
  // um profissional só para o serviço já vem escolhido, e a etapa não aparece
  if (await professionalStep.isVisible()) {
    await professionalStep.locator("..").getByRole("button").first().click();
  }
  await expect(dateStep).toBeVisible();
  await expect(page.getByText(/^✓?\s*Profissional:/)).toBeVisible();
  // os dias em que a loja fecha aparecem, desligados
  const dates = dateStep.locator("..").getByRole("button", { disabled: false });
  let slotSelected = false;

  // data e horário são uma tela só: o dia sem horário livre é trocado ali mesmo
  for (let index = 0; index < (await dates.count()); index += 1) {
    await dates.nth(index).click();
    await expect(dates.nth(index)).toHaveAttribute("aria-pressed", "true");
    await expect(page.getByRole("heading", { name: /escolha o horário/i })).toBeVisible();
    await expect(dateStep).toBeVisible();
    const slots = page.getByRole("button", { name: /^\d{2}:\d{2}$/ });
    await expect
      .poll(
        async () =>
          (await slots.count()) > 0 ||
          (await page.getByText(/sem horários livres neste dia/i).count()) > 0,
      )
      .toBe(true);
    if ((await slots.count()) > 0) {
      await slots.first().click();
      slotSelected = true;
      break;
    }
  }

  expect(slotSelected, "a loja pública deve oferecer ao menos um horário em 14 dias").toBe(true);
  await expect(page.getByRole("heading", { name: /seus dados/i })).toBeVisible();
  await expect(page.getByLabel(/^nome$/i)).toBeVisible();
  await expect(page.getByLabel(/^telefone$/i)).toBeVisible();
  await expect(page.getByRole("button", { name: /finalizar agendamento/i })).toBeVisible();
});

test("marketplace responde e não mente sobre estar vazio", async ({ page }) => {
  // /buscar sem cidade redireciona para a busca única do Brizu (/sou-cliente).
  await page.goto("/buscar?q=&uf=&cidade=");
  await expect(page).toHaveURL(/\/sou-cliente/);
  await expect(page.locator("body")).toBeVisible();
  // Sem cidade a busca pergunta "onde?" em vez de listar o país (R58 F0.2b): nada de lista,
  // e nada de "nenhuma encontrada" (o antipadrão de tratar falha de leitura como lista vazia).
  await expect(
    page.getByRole("heading", { level: 1, name: /Encontre onde agendar/ }),
  ).toBeVisible();
  await expect(page.getByRole("combobox", { name: "Sua cidade" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Usar minha localização" })).toBeVisible();
  await expect(page.getByText(/estabelecimentos? encontrados?/)).toHaveCount(0);
  const vazio = page.getByText(/nenhum(a)? (barbearia|loja|estabelecimento) encontrad/i);
  await expect(vazio).toHaveCount(0);
});

test("/buscar antigo redireciona 301 para /sou-cliente levando os filtros", async ({
  request,
  page,
}) => {
  const res = await request.get("/buscar?q=unhas%20gel&uf=df&cidade=Bras%C3%ADlia", {
    maxRedirects: 0,
  });
  expect(res.status()).toBe(301);
  const destino = new URL(res.headers()["location"] ?? "", "http://x");
  expect(destino.pathname).toBe("/sou-cliente");
  expect(destino.searchParams.get("q")).toBe("unhas gel");
  expect(destino.searchParams.get("uf")).toBe("DF");
  expect(destino.searchParams.get("cidade")).toBe("Brasília");

  await page.goto("/buscar?q=pilates&uf=sp&cidade=Campinas");
  await expect(page).toHaveURL(/\/sou-cliente\?.*q=pilates/);
  await expect(page).toHaveURL(/uf=SP/);
  await expect(page).toHaveURL(/cidade=Campinas/);
});

test("sitemap leva a loja que os buscadores podem mostrar, e deixa de fora a que não", async ({
  page,
}) => {
  await page.goto(`/${LOJA}`);
  const robots = await page.locator('meta[name="robots"]').getAttribute("content");
  expect(robots?.includes("noindex") ?? false).toBe(!LOJA_INDEXAVEL);
  const res = await page.request.get("/sitemap.xml");
  expect(res.status()).toBe(200);
  const xml = await res.text();
  expect(xml.includes(`/${LOJA}</loc>`)).toBe(LOJA_INDEXAVEL);
});
