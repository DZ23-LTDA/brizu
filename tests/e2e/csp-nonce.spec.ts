/**
 * CSP com nonce (R64, A10): script embutido na página só roda com o código sorteado para
 * aquela resposta. Prova o ataque (um script posto no HTML não roda) e que nenhum script do
 * próprio app é barrado. O painel da dona, o da plataforma e a tela sem conexão são vigiados
 * pelos specs de acessibilidade (support/axe.ts chama a mesma conferência em toda tela).
 *
 * Com a loja semeada (scripts/e2e/agendamento-banco-local.sh) cobre também a página dela e o
 * /agendar; sem banco (npm run test:e2e:css) ficam as públicas.
 */
import { expect, test, type Page, type Response } from "@playwright/test";
import { LOJA } from "./support/agendamento";
import { semScriptBloqueado, vigiarScriptsBloqueados } from "./support/csp";

const PAGINAS = [
  "/",
  "/sou-cliente",
  "/login",
  ...(process.env.E2E_BOOK_TOKEN ? [`/${LOJA}`, `/agendar/${LOJA}`] : []),
];

const nonceDe = (r: Response | null) =>
  /script-src [^;]*'nonce-([^']+)'/.exec(r?.headers()["content-security-policy"] ?? "")?.[1];

/** Põe um script no HTML que o servidor mandou, como faria uma falha de injeção. */
async function injetar(page: Page, rota: string, html: string) {
  await page.route(
    (u) => u.pathname === rota,
    async (r) => {
      if (r.request().resourceType() !== "document") return r.fallback();
      const resposta = await r.fetch();
      const corpo = (await resposta.text()).replace("<head>", `<head>${html}`);
      expect(corpo).toContain(html);
      return r.fulfill({ response: resposta, body: corpo });
    },
  );
}

for (const rota of PAGINAS) {
  test(`${rota}: nenhum script do app é barrado, e a página não fica em cache compartilhado`, async ({
    page,
    context,
  }) => {
    await vigiarScriptsBloqueados(context);
    const resposta = await page.goto(rota);
    expect(resposta?.status()).toBe(200);
    const cabecalhos = resposta!.headers();
    const nonce = nonceDe(resposta);
    expect(nonce).toBeTruthy();
    expect(cabecalhos["content-security-policy"]).not.toMatch(/script-src[^;]*'unsafe-inline'/);
    expect(cabecalhos["cache-control"]).toMatch(/\bprivate\b|\bno-store\b/);
    await page.waitForLoadState("networkidle");
    // rola até o fim: os pedaços sob demanda também carregam
    await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
    await page.waitForLoadState("networkidle");
    await semScriptBloqueado(page, rota);
    // outro pedido, outro código
    const outro = nonceDe(await page.reload());
    expect(outro).toBeTruthy();
    expect(outro).not.toBe(nonce);
  });
}

test("ATAQUE: script embutido no HTML, sem o código ou com um código velho, não roda", async ({
  page,
  context,
  request,
}) => {
  const velho = /'nonce-([^']+)'/.exec(
    (await request.get("/")).headers()["content-security-policy"] ?? "",
  )![1];
  const bloqueios = await vigiarScriptsBloqueados(context);
  await injetar(
    page,
    "/",
    `<script>window.invadiu = 1</script><script nonce="${velho}">window.invadiu = 2</script>` +
      `<img src="data:," onerror="window.invadiu = 3">`,
  );
  await page.goto("/");
  await page.waitForLoadState("networkidle");
  expect(await page.evaluate(() => (window as { invadiu?: number }).invadiu)).toBeUndefined();
  await expect.poll(() => bloqueios.length).toBeGreaterThanOrEqual(3);
});

test("o convite do Google Agenda, HTML montado à mão, abre com a política própria dele", async ({
  page,
  context,
}) => {
  await vigiarScriptsBloqueados(context);
  const rota = "/api/public/google-calendar/invite";
  const resposta = await page.goto(`${rota}?t=convite-de-prova-0001`);
  expect(resposta?.status()).toBe(200);
  const cabecalhos = resposta!.headers();
  expect(cabecalhos["content-security-policy"]).toContain("default-src 'none'");
  expect(cabecalhos["content-security-policy"]).toContain("https://accounts.google.com");
  expect(cabecalhos["cache-control"]).toMatch(/\bno-store\b/);
  await expect(page.getByRole("button", { name: "Conectar com Google" })).toBeVisible();
  await semScriptBloqueado(page, rota);
});

test("o app acorda: o botão do menu responde depois da hidratação", async ({ page, context }) => {
  await vigiarScriptsBloqueados(context);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/");
  await page.waitForLoadState("networkidle");
  await page.getByRole("button", { name: "Abrir menu de navegação" }).click();
  await expect(page.getByRole("button", { name: "Fechar menu de navegação" })).toBeVisible();
  await semScriptBloqueado(page, "/");
});

test("o tema escolhido vale antes da primeira pintura (não pisca)", async ({ page, context }) => {
  await vigiarScriptsBloqueados(context);
  await page.addInitScript(() => {
    localStorage.setItem("vite-ui-theme", "light");
    // o tema em cada quadro, desde o primeiro com conteúdo
    const temas: (string | null)[] = [];
    Object.assign(window, { __temas: temas });
    const anotar = () => {
      if (document.body) temas.push(document.documentElement.getAttribute("data-theme"));
      if (temas.length < 30) requestAnimationFrame(anotar);
    };
    requestAnimationFrame(anotar);
  });
  await page.goto("/");
  await page.waitForFunction(() => (window as unknown as { __temas: [] }).__temas.length >= 30);
  const temas = await page.evaluate(() => (window as unknown as { __temas: string[] }).__temas);
  expect(new Set(temas)).toEqual(new Set(["light"]));
  await semScriptBloqueado(page, "/");
});
