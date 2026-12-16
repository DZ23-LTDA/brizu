/**
 * Passada de responsividade, contraste e foco das telas de financeiro e relatórios do painel da
 * dona, em 360, 390, 768 e 1280 px, nos dois temas (axe WCAG 2.2 AA, sem estouro lateral,
 * controles de 44 px em toque e foco nunca escondido atrás de barra fixa).
 *
 * Roda por scripts/e2e/agendamento-banco-local.sh, com a semente, a dona de teste e as fixtures
 * painel-do-profissional.sql (agendamentos e comissões) e painel-cadastros.sql.
 */
import { abrirContexto, carregarTela, conferirAxe, TEMAS } from "./support/axe";
import { expect, test } from "./support/equipe-de-teste";
import { focoEncoberto } from "./support/foco";
import { LARGURAS_DA_PASSADA, medirTela } from "./support/medidas-de-tela";

// o título de cada tela prova que a medida é da tela pedida
const TELAS = [
  { caminho: "/admin/financeiro", titulo: /^Financeiro/ },
  { caminho: "/admin/financeiro/cartoes", titulo: /^Pagamentos/ },
  { caminho: "/admin/financeiro/recebimentos", titulo: /^Recebimentos/ },
  { caminho: "/admin/comissoes", titulo: /^Comissões/ },
  { caminho: "/admin/relatorios", titulo: /^Relatórios/ },
  // Satisfação não tem título próprio: o cartão "Promotores" a identifica
  { caminho: "/admin/satisfacao", titulo: /./ },
  { caminho: "/admin/growth", titulo: /Consultor de crescimento/ },
  { caminho: "/admin/sofia-impacto", titulo: /^Impacto da IA Sofia/ },
];

for (const tema of TEMAS)
  for (const l of LARGURAS_DA_PASSADA)
    test(`admin, financeiro: medidas, contraste e foco, ${l.nome}, ${tema}`, async ({
      browser,
      sessaoDaDona,
    }) => {
      // oito telas numa sessão só (axe, medida e Tab em cada)
      test.setTimeout(600_000);
      const ctx = await abrirContexto(browser, l, tema, { storageState: sessaoDaDona });
      const page = await ctx.newPage();
      const problemas: string[] = [];
      try {
        for (const { caminho, titulo } of TELAS) {
          await carregarTela(page, caminho, titulo, tema);
          // a tela pedida, e não a de erro: o conteúdo principal tem título e não pede nova tentativa
          await expect(page.getByRole("main")).not.toContainText("Algo deu errado");
          if (caminho === "/admin/satisfacao")
            await expect(page.getByText("Promotores").first()).toBeAttached();
          await conferirAxe(page, `${caminho} ${l.nome} ${tema}`).catch((erro: Error) =>
            problemas.push(`${caminho}: axe ${erro.message.split("\n").slice(0, 3).join(" ")}`),
          );
          const m = await medirTela(page, l.celular);
          if (m.estouro)
            problemas.push(`${caminho}: rolagem horizontal ${JSON.stringify(m.estouro)}`);
          for (const f of m.foraDaTela) problemas.push(`${caminho}: fora da tela ${f}`);
          for (const a of m.alvosPequenos) problemas.push(`${caminho}: toque pequeno ${a}`);
          for (const quem of await focoEncoberto(page))
            problemas.push(`${caminho}: "${quem}" focado atrás de barra fixa`);
        }
        expect(problemas).toEqual([]);
      } finally {
        await ctx.close();
      }
    });
