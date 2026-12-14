/**
 * WCAG 2.2 AA (axe-core) nas telas que precisam de banco: página da loja,
 * agendamento público e o painel da dona (Hoje, Agenda, Clientes e Atendimento), nos dois temas, em 390 px e 1280 px.
 *
 * Roda por scripts/e2e/agendamento-banco-local.sh, depois do e2e do
 * agendamento e com a mesma semente (loja, dona de teste e reservas): no PC e
 * no job banco-descartavel do CI.
 */
import { LOJA } from "./support/agendamento";
import { abrirContexto, carregarTela, conferirAxe, LARGURAS, TEMAS } from "./support/axe";
import { expect, test } from "./support/equipe-de-teste";
import { requireE2EEnv } from "./support/safety";

// nada de exigir variável ao carregar o arquivo: isso derrubaria a listagem da
// suíte inteira. A falta delas reprova dentro do teste.
const TOKEN = process.env.E2E_BOOK_TOKEN;
// o nome da loja traz o token desta execução: prova de que o app lê este banco
const NOME_DA_LOJA = new RegExp(TOKEN ?? "CI Semente Barbearia A");

const PUBLICAS = [
  { caminho: `/${LOJA}`, titulo: NOME_DA_LOJA },
  { caminho: `/agendar/${LOJA}`, titulo: /^Escolha o serviço$/ },
  // a busca do cliente lê o banco: sem ele mostra a tela de erro
  { caminho: "/sou-cliente", titulo: /Encontre onde/ },
];

const PAINEL = [
  { caminho: "/admin/hoje", titulo: /^Operação de Hoje$/ },
  { caminho: "/admin/agenda", titulo: /^Agenda$/ },
  { caminho: "/admin/clientes", titulo: /^Clientes$/ },
  { caminho: "/admin/atendimento", titulo: /Atendimento/ },
];

// tela, tema e percurso da página: mais que os 30 s padrão numa máquina carregada
test.describe.configure({ timeout: 120_000 });

for (const tela of PUBLICAS)
  for (const l of LARGURAS)
    for (const tema of TEMAS) {
      test(`axe: ${tela.caminho}, ${l.nome}, ${tema}`, async ({ browser }) => {
        requireE2EEnv("E2E_BOOK_TOKEN");
        const ctx = await abrirContexto(browser, l, tema);
        const page = await ctx.newPage();
        try {
          await carregarTela(page, tela.caminho, tela.titulo, tema);
          await conferirAxe(page, `${tela.caminho} ${l.nome} ${tema}`);
        } finally {
          await ctx.close();
        }
      });
    }

for (const tela of PAINEL)
  for (const l of LARGURAS)
    for (const tema of TEMAS) {
      test(`axe: ${tela.caminho}, ${l.nome}, ${tema}`, async ({ browser, sessaoDaDona }) => {
        const ctx = await abrirContexto(browser, l, tema, { storageState: sessaoDaDona });
        const page = await ctx.newPage();
        try {
          await carregarTela(page, tela.caminho, tela.titulo, tema);
          // a Agenda abre em hoje; as reservas da semente estão no dia-alvo
          if (tela.caminho === "/admin/agenda") {
            await page.getByLabel("Data").fill(requireE2EEnv("E2E_DIA"));
            await expect(page.getByText("Cliente do horário ocupado").first()).toBeVisible({
              timeout: 30_000,
            });
          }
          await conferirAxe(page, `${tela.caminho} ${l.nome} ${tema}`);
        } finally {
          await ctx.close();
        }
      });
    }

// WCAG 2.1.1 e 2.4.3: o diálogo abre pelo teclado, prende o foco e o devolve ao
// botão que o abriu; aberto, passa pelo mesmo axe
for (const tema of TEMAS) {
  test(`teclado e axe: novo agendamento na Agenda, ${tema}`, async ({ browser, sessaoDaDona }) => {
    const ctx = await abrirContexto(browser, LARGURAS[1], tema, { storageState: sessaoDaDona });
    const page = await ctx.newPage();
    try {
      await carregarTela(page, "/admin/agenda", /^Agenda$/, tema);
      // dia futuro: o "Novo" abre o diálogo a qualquer hora em que o teste rode
      await page.getByLabel("Data").fill(requireE2EEnv("E2E_DIA"));
      const abrir = page.getByRole("button", { name: "Novo", exact: true });
      await abrir.focus();
      await page.keyboard.press("Enter");
      const dialogo = page.getByRole("dialog", { name: "Novo agendamento" });
      await expect(dialogo).toBeVisible();
      // uma volta inteira de Tab sem sair do diálogo
      for (let i = 0; i < 25; i += 1) {
        await page.keyboard.press("Tab");
        // contains() vale também quando o foco está no próprio diálogo
        expect(await dialogo.evaluate((el) => el.contains(document.activeElement))).toBe(true);
      }
      await conferirAxe(page, `agenda novo agendamento ${tema}`);
      await page.keyboard.press("Escape");
      await expect(dialogo).toHaveCount(0);
      await expect(abrir).toBeFocused();
    } finally {
      await ctx.close();
    }
  });
}
