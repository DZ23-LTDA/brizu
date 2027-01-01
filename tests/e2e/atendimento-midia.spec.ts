/**
 * Mídia do Atendimento pela fila atômica (migração 20261124002410), no navegador
 * real, com a dona de teste logada (support/equipe-de-teste.ts), no desktop (1280)
 * e no celular (390). Cada tela usa a SUA conversa (fixture
 * tests/e2e/fixtures/atendimento-midia.sql), já assumida pela dona:
 *   C1  anexa uma imagem sintética: "Arquivo adicionado à fila de envio" e a
 *       mensagem aparece na conversa, "Na fila";
 *   C2  anexa o MESMO arquivo: "Este arquivo já foi enviado nesta conversa", com
 *       "Enviar de novo"; nada sai sem o clique;
 *   C3  clica "Enviar de novo": a segunda mensagem entra na fila;
 *   C4  anexa um PDF sintético e a chamada que leva o arquivo cai (uma vez):
 *       "Não confirmamos o envio"; depois de recarregar, a tela mostra o MESMO
 *       pedido, e Repetir com o mesmo PDF o põe na fila.
 * O executor (scripts/e2e/agendamento-banco-local.sh) confere no banco o conjunto
 * exato: 3 mensagens na fila e 3 pedidos enfileirados por conversa (imagem com
 * reenvio 0 e 1, PDF com reenvio 0), nenhum pedido aberto ou cancelado. No CI
 * (E2E_ENTREGA_MIDIA=1, 6ae62d4d) ele segue até a entrega: chama o cron do outbox
 * até DELIVERED, confere as 6 mensagens 'sent' com external_id e, no registro da
 * Evolution simulada (scripts/e2e/evolution-simulada.mjs), os 6 envios com o
 * sha256 dos bytes anexados. No PC, sem as variáveis de entrega, para no 'queued'.
 *
 * Os arquivos são gerados aqui (imagem de cor sólida e um PDF mínimo): nada de
 * foto real nem dado pessoal.
 */
import type { Page } from "@playwright/test";

import { expect, test } from "./support/equipe-de-teste";
import { requireE2EEnv } from "./support/safety";

const CONVERSA = {
  "desktop-chromium": { nome: "Mídia e2e desktop", largura: 1280, altura: 800 },
  "mobile-chromium": { nome: "Mídia e2e celular", largura: 390, altura: 844 },
} as const;

// navegador real, máquina carregada no CI e mensagens que chegam por consulta
// periódica (5 s): mais que os 30 s padrão
test.describe.configure({ timeout: 240_000 });

/** imagem PNG sintética (cor sólida), gerada pelo próprio navegador */
async function imagemSintetica(page: Page, cor: string): Promise<Buffer> {
  const base64 = await page.evaluate(async (c) => {
    const canvas = document.createElement("canvas");
    canvas.width = 64;
    canvas.height = 64;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("sem canvas 2d");
    ctx.fillStyle = c;
    ctx.fillRect(0, 0, 64, 64);
    return canvas.toDataURL("image/png").split(",")[1] ?? "";
  }, cor);
  return Buffer.from(base64, "base64");
}

/** PDF mínimo e válido, sem dado pessoal */
function pdfSintetico(marca: string): Buffer {
  return Buffer.from(
    [
      "%PDF-1.4",
      "1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj",
      "2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj",
      "3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 72 72] >> endobj",
      `% e2e ${marca}`,
      "trailer << /Root 1 0 R >>",
      "%%EOF",
    ].join("\n"),
  );
}

async function anexar(page: Page, nome: string, mimeType: string, buffer: Buffer) {
  const anexo = page.getByRole("button", { name: "Anexar arquivo" });
  await expect(anexo).toBeEnabled({ timeout: 30_000 });
  const escolha = page.waitForEvent("filechooser");
  await anexo.click();
  await (await escolha).setFiles({ name: nome, mimeType, buffer });
}

async function abrirConversa(page: Page, nome: string) {
  await page.goto("/admin/atendimento");
  await page
    .getByRole("button", { name: new RegExp(nome) })
    .first()
    .click();
  // o cabeçalho da conversa traz o nome com o token: o app lê ESTE banco
  await expect(page.getByRole("heading", { name: nome })).toBeVisible({ timeout: 30_000 });
}

/** quantas mensagens de mídia "Na fila" a conversa aberta mostra */
const naFila = (page: Page) => page.getByText("Na fila", { exact: true });

test("mídia do Atendimento: fila, o mesmo arquivo, Enviar de novo e recarregar no meio", async ({
  browser,
  sessaoDaDona,
}, testInfo) => {
  const tela = CONVERSA[testInfo.project.name as keyof typeof CONVERSA];
  // o executor chama só os dois projetos que têm conversa; outro projeto (tablet)
  // não tem fixture e fica de fora, com o motivo no relatório
  test.skip(!tela, `o e2e da mídia não tem conversa para o projeto ${testInfo.project.name}`);
  if (!tela) return;
  const token = requireE2EEnv("E2E_BOOK_TOKEN");
  const nome = `${tela.nome} ${token}`;

  const ctx = await browser.newContext({
    storageState: sessaoDaDona,
    viewport: { width: tela.largura, height: tela.altura },
  });
  const page = await ctx.newPage();
  try {
    await abrirConversa(page, nome);
    await expect(naFila(page)).toHaveCount(0);

    // C1: a imagem entra na fila
    const imagem = await imagemSintetica(page, "#2f6f4f");
    await anexar(page, "foto-e2e.png", "image/png", imagem);
    await expect(page.getByText("Arquivo adicionado à fila de envio.")).toBeVisible({
      timeout: 60_000,
    });
    await expect(naFila(page)).toHaveCount(1, { timeout: 30_000 });

    // C2: o mesmo arquivo não sai de novo sem o clique
    await anexar(page, "foto-e2e.png", "image/png", imagem);
    const aviso = page.getByText(/Este arquivo já foi enviado nesta conversa/);
    await expect(aviso).toBeVisible({ timeout: 60_000 });
    await expect(naFila(page)).toHaveCount(1);
    // o aviso fica até a pessoa agir (WCAG 2.2.1): depois de uma espera maior que
    // a de um toast e que a consulta das mensagens (5 s), continua lá, e nada saiu
    await page.waitForTimeout(8_000);
    await expect(aviso).toBeVisible();
    await expect(naFila(page)).toHaveCount(1);

    // C3: "Enviar de novo" põe a segunda na fila (o executor confere no banco o
    // conjunto exato: 3 envios por tela, nenhum a mais)
    await page.getByRole("button", { name: "Enviar de novo" }).click();
    await expect(aviso).toHaveCount(0);
    await expect(naFila(page)).toHaveCount(2, { timeout: 60_000 });

    // C4: a chamada que leva o arquivo cai uma vez (o servidor nunca a recebe)
    let derrubada = false;
    await page.route("**/_serverFn/**", async (route) => {
      const corpo = route.request().postData() ?? "";
      if (!derrubada && corpo.includes("dataBase64")) {
        derrubada = true;
        await route.abort("failed");
        return;
      }
      await route.continue();
    });
    const pdf = pdfSintetico(token);
    await anexar(page, "contrato-e2e.pdf", "application/pdf", pdf);
    await expect(page.getByText(/Não confirmamos o envio de “contrato-e2e.pdf”/)).toBeVisible({
      timeout: 60_000,
    });
    expect(derrubada).toBe(true);
    await page.unroute("**/_serverFn/**");

    // recarregar no meio: a tela nova lê o MESMO pedido do banco
    await page.reload();
    await abrirConversa(page, nome);
    await expect(
      page.getByText(/Há um envio em preparo nesta conversa: “contrato-e2e.pdf”/),
    ).toBeVisible({ timeout: 30_000 });
    await expect(page.getByRole("button", { name: "Anexar arquivo" })).toBeDisabled();
    const repetir = page.getByRole("button", { name: "Repetir envio" });
    await expect(repetir).toBeEnabled({ timeout: 30_000 });
    const escolha = page.waitForEvent("filechooser");
    await repetir.click();
    await (
      await escolha
    ).setFiles({ name: "contrato-e2e.pdf", mimeType: "application/pdf", buffer: pdf });
    await expect(page.getByText("Arquivo adicionado à fila de envio.")).toBeVisible({
      timeout: 60_000,
    });
    await expect(naFila(page)).toHaveCount(3, { timeout: 60_000 });
    await expect(page.getByText(/Há um envio em preparo nesta conversa/)).toHaveCount(0);
  } finally {
    await ctx.close();
  }
});
