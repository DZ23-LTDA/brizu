/**
 * Passada de responsividade, contraste e foco das telas de cadastro do painel da dona, em 360,
 * 390, 768 e 1280 px, nos dois temas (axe WCAG 2.2 AA, sem estouro lateral, controles de 44 px
 * em toque e foco nunca escondido atrás de barra fixa).
 *
 * Roda por scripts/e2e/agendamento-banco-local.sh, com a semente, a dona de teste e a fixture
 * painel-cadastros.sql (linhas de nome comprido em cada cadastro).
 */
import { abrirContexto, carregarTela, conferirAxe, TEMAS } from "./support/axe";
import { expect, test } from "./support/equipe-de-teste";
import { focoEncoberto } from "./support/foco";
import { LARGURAS_DA_PASSADA, medirTela } from "./support/medidas-de-tela";

// o dado da fixture prova que a tabela foi medida COM linhas
const COMPRIDO = /Hidratação capilar com queratina/;
const TELAS: { caminho: string; dado: RegExp; tambem?: RegExp }[] = [
  { caminho: "/admin/servicos", dado: COMPRIDO },
  { caminho: "/admin/profissionais", dado: /Francisco de Assis/ },
  { caminho: "/admin/tipos", dado: COMPRIDO },
  { caminho: "/admin/grupos", dado: /Clientes VIP que vêm/ },
  { caminho: "/admin/pacotes", dado: COMPRIDO },
  { caminho: "/admin/pacotes-vendidos", dado: /Pacotes Vendidos/ },
  { caminho: "/admin/estoque", dado: COMPRIDO, tambem: /^Já conferi$/ },
  { caminho: "/admin/fornecedores", dado: COMPRIDO },
  { caminho: "/admin/equipamentos", dado: COMPRIDO },
  { caminho: "/admin/cupons", dado: /ANIVERSARIANTEDOMES1/ },
  { caminho: "/admin/promocoes", dado: COMPRIDO },
  { caminho: "/admin/clubes", dado: COMPRIDO },
  { caminho: "/admin/assinaturas", dado: /Minha Assinatura/ },
];

for (const tema of TEMAS)
  for (const l of LARGURAS_DA_PASSADA)
    test(`admin, cadastros: medidas, contraste e foco, ${l.nome}, ${tema}`, async ({
      browser,
      sessaoDaDona,
    }) => {
      // treze telas numa sessão só (axe, medida e Tab em cada)
      test.setTimeout(900_000);
      const ctx = await abrirContexto(browser, l, tema, { storageState: sessaoDaDona });
      const page = await ctx.newPage();
      const problemas: string[] = [];
      try {
        for (const tela of TELAS) {
          await carregarTela(page, tela.caminho, /./, tema);
          if (tela.dado) await expect(page.getByText(tela.dado).first()).toBeAttached();
          if (tela.tambem) await expect(page.getByText(tela.tambem).first()).toBeAttached();
          await conferirAxe(page, `${tela.caminho} ${l.nome} ${tema}`).catch((erro: Error) =>
            problemas.push(
              `${tela.caminho}: axe ${erro.message.split("\n").slice(0, 3).join(" ")}`,
            ),
          );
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
