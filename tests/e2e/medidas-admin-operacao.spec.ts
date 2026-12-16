/**
 * Passada de responsividade, contraste e foco das telas de operação do painel da dona: Hoje,
 * Agenda, Clientes, Atendimento, Comandas, Fila e Caixa, em 360, 390, 768 e 1280 px, nos dois
 * temas (axe WCAG 2.2 AA, sem estouro lateral, controles de 44 px em toque e foco nunca
 * escondido atrás de barra fixa).
 *
 * Roda por scripts/e2e/agendamento-banco-local.sh, com a semente, a dona de teste e a fixture
 * painel-do-profissional.sql (agendamentos e clientes de nome comprido na loja A).
 */
import { abrirContexto, carregarTela, conferirAxe, TEMAS } from "./support/axe";
import { expect, test } from "./support/equipe-de-teste";
import { focoEncoberto } from "./support/foco";
import { LARGURAS_DA_PASSADA, medirTela } from "./support/medidas-de-tela";

const TELAS = [
  // o nome comprido da fixture prova que Hoje e Clientes foram medidas COM dados
  { caminho: "/admin/hoje", titulo: /^Operação de Hoje/, dado: /Maria Aparecida/ },
  { caminho: "/admin/agenda", titulo: /^Agenda$/, dado: null },
  { caminho: "/admin/clientes", titulo: /^Clientes/, dado: /Maria Aparecida/ },
  { caminho: "/admin/atendimento", titulo: /Central de Atendimento/, dado: null },
  { caminho: "/admin/comandas", titulo: /^Comandas/, dado: null },
  { caminho: "/admin/fila", titulo: /Lista de espera/, dado: null },
  { caminho: "/admin/caixa", titulo: /Sessões de caixa/, dado: null },
];

for (const tema of TEMAS)
  for (const l of LARGURAS_DA_PASSADA)
    test(`admin, operação: medidas, contraste e foco, ${l.nome}, ${tema}`, async ({
      browser,
      sessaoDaDona,
    }) => {
      // sete telas numa sessão só (axe, medida e Tab em cada)
      test.setTimeout(600_000);
      const ctx = await abrirContexto(browser, l, tema, { storageState: sessaoDaDona });
      const page = await ctx.newPage();
      const problemas: string[] = [];
      try {
        for (const tela of TELAS) {
          await carregarTela(page, tela.caminho, tela.titulo, tema);
          if (tela.dado) await expect(page.getByText(tela.dado).first()).toBeAttached();
          // a exceção de 24 px só vale se a grade densa apareceu de verdade
          if (tela.caminho === "/admin/agenda")
            await expect(page.locator("[data-alvo-denso]").first()).toBeAttached();
          // junta a violação à lista em vez de parar na primeira tela: uma execução mostra todas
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
