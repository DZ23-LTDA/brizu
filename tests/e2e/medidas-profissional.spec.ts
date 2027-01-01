/**
 * Passada de responsividade, contraste e foco do painel do profissional: início, agenda,
 * comissões e perfil, em 360, 390, 768 e 1280 px, nos dois temas (axe WCAG 2.2 AA, sem estouro
 * lateral, controles de 44 px em toque e foco nunca escondido atrás de barra fixa).
 *
 * Roda por scripts/e2e/agendamento-banco-local.sh, com a semente, a dona de teste (que também é
 * profissional da loja A) e a fixture painel-do-profissional.sql.
 */
import { abrirContexto, carregarTela, conferirAxe, TEMAS } from "./support/axe";
import { expect, test } from "./support/equipe-de-teste";
import { focoEncoberto } from "./support/foco";
import { LARGURAS_DA_PASSADA, medirTela } from "./support/medidas-de-tela";

const TELAS = [
  // o nome comprido da fixture prova que a tela foi medida COM dados
  { caminho: "/professional", titulo: /^Meu painel$/, dados: [] },
  {
    caminho: "/professional/agenda",
    titulo: /^Minha agenda$/,
    dados: [/Maria Aparecida/, /^Retirar pedido$/],
  },
  { caminho: "/professional/comissoes", titulo: /^Minhas comissões$/, dados: [/12\.34[0-9],/] },
  { caminho: "/professional/perfil", titulo: /^Meu perfil$/, dados: [] },
];

for (const tema of TEMAS)
  for (const l of LARGURAS_DA_PASSADA)
    test(`painel do profissional: medidas, contraste e foco, ${l.nome}, ${tema}`, async ({
      browser,
      sessaoDaDona,
    }) => {
      // quatro telas numa sessão só (axe, medida e Tab em cada)
      test.setTimeout(480_000);
      const ctx = await abrirContexto(browser, l, tema, { storageState: sessaoDaDona });
      const page = await ctx.newPage();
      const problemas: string[] = [];
      try {
        for (const tela of TELAS) {
          await carregarTela(page, tela.caminho, tela.titulo, tema);
          for (const dado of tela.dados) await expect(page.getByText(dado).first()).toBeAttached();
          await conferirAxe(page, `${tela.caminho} ${l.nome} ${tema}`);
          const m = await medirTela(page, l.celular);
          if (m.estouro)
            problemas.push(`${tela.caminho}: rolagem horizontal ${JSON.stringify(m.estouro)}`);
          for (const f of m.foraDaTela) problemas.push(`${tela.caminho}: fora da tela ${f}`);
          for (const a of m.alvosPequenos) problemas.push(`${tela.caminho}: toque pequeno ${a}`);
          for (const quem of await focoEncoberto(page))
            problemas.push(`${tela.caminho}: "${quem}" focado atrás de barra fixa`);
        }
        expect(problemas).toEqual([]);
      } finally {
        await ctx.close();
      }
    });
