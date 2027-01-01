/**
 * Passada de responsividade, contraste e foco das telas de comunicação e da loja no painel da
 * dona, em 360, 390, 768 e 1280 px, nos dois temas (axe WCAG 2.2 AA, sem estouro lateral,
 * controles de 44 px em toque e foco nunca escondido atrás de barra fixa).
 *
 * Roda por scripts/e2e/agendamento-banco-local.sh, com a semente, a dona de teste e as fixtures
 * do painel. Ficam de fora as telas com parâmetro (QR do check-in e conversa da Sofia) e as que
 * redirecionam para outra (/admin/blog e /admin/sofia).
 */
import { abrirContexto, carregarTela, conferirAxe, TEMAS } from "./support/axe";
import { expect, test } from "./support/equipe-de-teste";
import { focoEncoberto } from "./support/foco";
import { LARGURAS_DA_PASSADA, medirTela } from "./support/medidas-de-tela";

const TELAS = [
  "/admin/mensagens",
  "/admin/lembretes",
  "/admin/automacoes",
  "/admin/whatsapp",
  "/admin/whatsapp-templates",
  "/admin/marketplace",
  "/admin/galeria",
  "/admin/preferencias",
  "/admin/configuracoes",
  "/admin/configuracoes/integracoes",
  "/admin/configuracoes/recebimentos",
  "/admin/nota-fiscal",
  "/admin/nota-fiscal/notas",
  "/admin/funcionamento",
  "/admin/horarios-da-equipe",
  "/admin/protecao",
  "/admin/acessos",
  "/admin/fidelidade",
];

for (const tema of TEMAS)
  for (const l of LARGURAS_DA_PASSADA)
    test(`admin, comunicação e loja: medidas, contraste e foco, ${l.nome}, ${tema}`, async ({
      browser,
      sessaoDaDona,
    }) => {
      // dezoito telas numa sessão só (axe, medida e Tab em cada)
      test.setTimeout(1_200_000);
      const ctx = await abrirContexto(browser, l, tema, { storageState: sessaoDaDona });
      const page = await ctx.newPage();
      const problemas: string[] = [];
      const medir = async (tela: string) => {
        await conferirAxe(page, `${tela} ${l.nome} ${tema}`).catch((erro: Error) =>
          problemas.push(`${tela}: axe ${erro.message.split("\n").slice(0, 3).join(" ")}`),
        );
        const m = await medirTela(page, l.celular);
        if (m.estouro) problemas.push(`${tela}: rolagem horizontal ${JSON.stringify(m.estouro)}`);
        for (const f of m.foraDaTela) problemas.push(`${tela}: fora da tela ${f}`);
        for (const a of m.alvosPequenos) problemas.push(`${tela}: toque pequeno ${a}`);
        for (const quem of await focoEncoberto(page))
          problemas.push(`${tela}: "${quem}" focado atrás de barra fixa`);
      };
      try {
        for (const caminho of TELAS) {
          // tela que não termina de carregar entra na lista e as outras seguem sendo medidas
          await carregarTela(page, caminho, /./, tema).catch((erro: Error) =>
            problemas.push(`${caminho}: não carregou (${erro.message.split("\n")[0]})`),
          );
          // a tela pedida, e não a de erro: o conteúdo principal tem título e não pede nova tentativa
          await expect(page.getByRole("main")).not.toContainText("Algo deu errado");
          await medir(caminho);
          // a recompensa acima de Bronze (fixture painel-cadastros.sql) fica na outra aba
          if (caminho === "/admin/fidelidade") {
            await page.getByRole("tab", { name: "Recompensas", exact: true }).click();
            await expect(page.getByText(/^Liberar para todos$/).first()).toBeVisible();
            await medir(`${caminho} recompensas`);
          }
        }
        expect(problemas).toEqual([]);
      } finally {
        await ctx.close();
      }
    });
