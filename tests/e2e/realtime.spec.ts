import { test, expect, type Page, type BrowserContext } from "@playwright/test";
import { assertMutableE2ETarget, requireE2EEnv } from "./support/safety";

/**
 * Tempo real de verdade: duas sessões, dois navegadores, uma agenda.
 *
 * O produto promete que o que o cliente faz no celular aparece na agenda da
 * loja sem ninguém apertar "atualizar" — é isso que sustenta recepção e
 * profissional olhando a mesma agenda ao mesmo tempo. Um teste de uma aba só
 * não prova nada disso: o próprio `onChanged` local já recarregaria a lista.
 *
 * Aqui a página da loja NUNCA é recarregada depois de carregar. Se o estado do
 * agendamento mudar na tela dela, mudou por WebSocket.
 *
 * Caminho exercitado: `postgres_changes` sobre a publicação `supabase_realtime`
 * (que inclui `appointments`), consumido por `useAppointmentsRealtime`. O hook
 * não aplica o payload do evento — dispara releitura contra o banco. Então o
 * que aparece na tela veio do servidor, não do evento.
 *
 * A asserção é `[data-status]`, não texto. Procurar "Cancelado" na tela acerta
 * a LEGENDA da agenda e passa com a agenda congelada — foi o primeiro rascunho
 * deste teste, e passava sem tempo real nenhum.
 */

// Este teste abre DOIS navegadores e espera entrega por WebSocket. Numa máquina
// de 2 núcleos, com a outra suíte rodando junto, já levou 2 minutos e estourou o
// limite padrão — passando sozinho em 13 segundos. O limite alto não mascara
// nada: a asserção continua sendo "o bloco virou canceled sem recarregar".
test.setTimeout(180_000);

const DONO = process.env.E2E_EMAIL ?? "e2e@dz23.test";
// Conta e agendamento PRÓPRIOS deste teste. Compartilhar a linha com
// cancelamento-remarcacao.spec faz um dos dois perder por corrida em paralelo —
// e uma corrida entre testes se disfarça de falha de produto.
const CLIENTE = process.env.E2E_RT_EMAIL ?? "cliente-tempo-real@dz23.test";
const NOME_CLIENTE = process.env.E2E_RT_NAME ?? "Cliente Tempo Real";

async function entrar(page: Page, email: string, contexto: RegExp) {
  assertMutableE2ETarget("realtime appointment cancellation");
  const password = requireE2EEnv("E2E_PASSWORD");
  await page.goto("/login");
  await page
    .getByLabel(/e-?mail/i)
    .first()
    .fill(email);
  await page.getByLabel(/senha/i).first().fill(password);
  await page
    .getByRole("button", { name: /^entrar$/i })
    .first()
    .click();
  await expect(page).not.toHaveURL(/\/login/, { timeout: 25_000 });
  if (/escolher-contexto/.test(page.url())) {
    await page.getByRole("button", { name: contexto }).first().click();
  }
  await expect(page).not.toHaveURL(/escolher-contexto/, { timeout: 20_000 });
}

test("cancelamento do cliente chega na agenda da loja sem recarregar", async ({ browser }) => {
  const contextos: BrowserContext[] = [];
  try {
    const ctxLoja = await browser.newContext();
    const ctxCliente = await browser.newContext();
    contextos.push(ctxLoja, ctxCliente);
    const loja = await ctxLoja.newPage();
    // Quando este teste falha, a pergunta é sempre "o WebSocket subiu e o
    // servidor recusou algum binding?". A resposta só existe nos frames, e o
    // erro chega como mensagem `system`, não como falha de conexão — foi assim
    // que o binding morto de `appointment_holds` ficou invisível. Guardamos os
    // frames e só imprimimos se a asserção cair.
    const frames: string[] = [];
    loja.on("websocket", (ws) => {
      frames.push(`WS ABERTO ${ws.url().replace(/apikey=[^&]+/, "apikey=<omitido>")}`);
      const anota = (dir: string) => (f: { payload: string | Buffer }) => {
        const t = typeof f.payload === "string" ? f.payload : "";
        if (t && !t.includes("heartbeat")) frames.push(`${dir} ${t.slice(0, 400)}`);
      };
      ws.on("framesent", anota("WS>>"));
      ws.on("framereceived", anota("WS<<"));
      ws.on("close", () => frames.push("WS FECHADO"));
      ws.on("socketerror", (e) => frames.push(`WS ERRO ${e}`));
    });
    const cliente = await ctxCliente.newPage();

    // 1. O cliente entra e informa a data do próprio agendamento — a agenda da
    //    loja abre em "hoje", e o horário da fixture é dias à frente.
    await entrar(cliente, CLIENTE, /minha conta|\(cliente\)/i);
    await cliente.goto("/app");
    await expect(cliente.getByTestId("btn-cancelar").first()).toBeVisible({ timeout: 30_000 });
    const cartao = await cliente
      .getByTestId("btn-cancelar")
      .first()
      .locator("xpath=../..")
      .innerText();
    const br = cartao.match(/(\d{2})\/(\d{2})\/(\d{4})/);
    expect(br, `data não encontrada no cartão: ${cartao}`).not.toBeNull();
    const dataISO = `${br![3]}-${br![2]}-${br![1]}`;

    // 2. A loja abre a agenda NESSE dia e vê o agendamento ativo.
    await entrar(loja, DONO, /dono|propriet/i);
    await loja.goto("/admin/agenda");
    await loja.locator('input[type="date"]').first().fill(dataISO);
    const bloco = loja.getByTestId("agenda-appt").filter({ hasText: NOME_CLIENTE });
    await expect(bloco).toBeVisible({ timeout: 30_000 });
    await expect(bloco).not.toHaveAttribute("data-status", "canceled");

    // 3. O cliente cancela. A partir daqui a página da loja não é tocada.
    await cliente.getByTestId("btn-cancelar").first().click();
    await cliente.getByTestId("btn-confirmar-cancelamento").click();
    await expect(cliente.getByRole("dialog")).toBeHidden({ timeout: 20_000 });

    // 4. Sem reload: o bloco tem que virar "canceled" sozinho.
    try {
      await expect(bloco).toHaveAttribute("data-status", "canceled", { timeout: 90_000 });
    } catch (e) {
      console.log("frames do WebSocket da loja:\n" + frames.join("\n"));
      throw e;
    }
  } finally {
    for (const c of contextos) await c.close();
  }
});
