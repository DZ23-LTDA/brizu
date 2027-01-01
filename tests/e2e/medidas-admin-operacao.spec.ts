/**
 * Passada de responsividade, contraste e foco das telas de operação do painel da dona: Hoje,
 * Agenda, Clientes, Atendimento, Comandas, Fila e Caixa, em 360, 390, 768 e 1280 px, nos dois
 * temas (axe WCAG 2.2 AA, sem estouro lateral, controles de 44 px em toque e foco nunca
 * escondido atrás de barra fixa).
 *
 * Roda por scripts/e2e/agendamento-banco-local.sh, com a semente, a dona de teste e a fixture
 * painel-do-profissional.sql (agendamentos e clientes de nome comprido na loja A).
 */
import { mkdirSync } from "node:fs";
import { abrirAbaDaAgenda } from "./support/abas-da-agenda";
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
  { caminho: "/admin/caixa", titulo: /Abrir e fechar caixa/, dado: null },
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
          // até 767 px a Agenda abre na Lista (a tela nova do celular); a grade do Dia, com a
          // exceção de 24 px, é medida depois, na aba Dia. Acima disso o Dia é a aba inicial.
          const agendaNoCelular = tela.caminho === "/admin/agenda" && l.width <= 767;
          if (agendaNoCelular)
            await expect(page.getByRole("tab", { name: "Lista", exact: true })).toHaveAttribute(
              "aria-selected",
              "true",
              { timeout: 30_000 },
            );
          // a exceção de 24 px só vale se a grade densa apareceu de verdade
          else if (tela.caminho === "/admin/agenda")
            await expect(page.locator("[data-alvo-denso]").first()).toBeAttached();
          // junta a violação à lista em vez de parar na primeira tela: uma execução mostra todas
          await conferirAxe(page, `${tela.caminho} ${l.nome} ${tema}`).catch((erro: Error) =>
            problemas.push(
              `${tela.caminho}: axe ${erro.message.split("\n").slice(0, 3).join(" ")}`,
            ),
          );
          // recortes da tela visível de Clientes (topo e uma faixa dos cartões), anexados ao CI
          // a captura é evidência, não critério: se falhar, vira anotação do relatório e não reprova a auditoria
          if (tela.caminho === "/admin/clientes" && tela.dado) {
            // só letras e números no nome do arquivo: barra ou dois-pontos quebrariam o caminho
            const nome = `clientes-${test.info().project.name}-${l.nome.replace(/[^\p{L}\p{N}]+/gu, "")}-${tema}`;
            try {
              mkdirSync("test-results/visual", { recursive: true });
              await page.screenshot({ path: `test-results/visual/${nome}-topo.png` });
              // espera curta: se o nome não aparecer, a captura falha rápido em vez de travar a iteração
              await page.getByText(tela.dado).first().scrollIntoViewIfNeeded({ timeout: 2_000 });
              await page.screenshot({ path: `test-results/visual/${nome}-faixa.png` });
            } catch (erro) {
              test.info().annotations.push({
                type: "captura-visual",
                description: `${tela.caminho} ${l.nome} ${tema}: ${(erro as Error).message.split("\n")[0]}`,
              });
            } finally {
              // devolve a rolagem ao topo mesmo se a captura falhou: as medições seguintes dependem da posição na tela
              await page.evaluate(() => window.scrollTo(0, 0));
            }
          }
          // o chip de faltas sem registro (fixture painel-do-profissional.sql) tem de estar na
          // Agenda: fechado (no nível do título, com alvo de 44 px) e aberto (a janela com a lista
          // e "Registrar para cobrança")
          if (tela.caminho === "/admin/agenda") {
            const verFaltas = page.getByRole("button", { name: /^\d+ faltas? sem registro/ });
            await expect(
              verFaltas,
              "o chip de faltas sem registro aparece na Agenda",
            ).toBeVisible();
            const caixaDoChip = await verFaltas.boundingBox();
            expect(caixaDoChip?.height ?? 0, "alvo do chip de faltas").toBeGreaterThanOrEqual(44);
            const fechada = await medirTela(page, l.celular);
            for (const f of fechada.foraDaTela)
              problemas.push(`${tela.caminho} chip fechado: fora da tela ${f}`);
            await verFaltas.click();
            await expect(
              page.getByRole("button", { name: /Registrar para cobrança/ }).first(),
            ).toBeVisible();
            await conferirAxe(page, `${tela.caminho} chip aberto ${l.nome} ${tema}`).catch(
              (erro: Error) =>
                problemas.push(
                  `${tela.caminho} chip aberto: axe ${erro.message.split("\n").slice(0, 3).join(" ")}`,
                ),
            );
            // a chip aberto também é medida (rolagem, fora da tela, toque), não só o axe
            const aberta = await medirTela(page, l.celular);
            if (aberta.estouro) problemas.push(`${tela.caminho} chip aberto: rolagem horizontal`);
            for (const f of aberta.foraDaTela)
              problemas.push(`${tela.caminho} chip aberto: fora da tela ${f}`);
            for (const a of aberta.alvosPequenos)
              problemas.push(`${tela.caminho} chip aberto: toque pequeno ${a}`);
            await page.keyboard.press("Escape");
            await expect(verFaltas).toBeVisible();
          }
          const m = await medirTela(page, l.celular);
          if (m.estouro)
            problemas.push(`${tela.caminho}: rolagem horizontal ${JSON.stringify(m.estouro)}`);
          for (const f of m.foraDaTela) problemas.push(`${tela.caminho}: fora da tela ${f}`);
          for (const a of m.alvosPequenos) problemas.push(`${tela.caminho}: toque pequeno ${a}`);
          for (const quem of await focoEncoberto(page))
            problemas.push(`${tela.caminho}: "${quem}" focado atrás de barra fixa`);
          // celular: agora o Dia (uma coluna, a do primeiro profissional), com a grade densa
          if (agendaNoCelular) {
            await abrirAbaDaAgenda(page, "Dia");
            await expect(page.locator("[data-alvo-denso]").first()).toBeAttached({
              timeout: 30_000,
            });
            await conferirAxe(page, `${tela.caminho} dia ${l.nome} ${tema}`).catch((erro: Error) =>
              problemas.push(
                `${tela.caminho} dia: axe ${erro.message.split("\n").slice(0, 3).join(" ")}`,
              ),
            );
            const dia = await medirTela(page, l.celular);
            if (dia.estouro) problemas.push(`${tela.caminho} dia: rolagem horizontal`);
            for (const f of dia.foraDaTela)
              problemas.push(`${tela.caminho} dia: fora da tela ${f}`);
            for (const a of dia.alvosPequenos)
              problemas.push(`${tela.caminho} dia: toque pequeno ${a}`);
            for (const quem of await focoEncoberto(page))
              problemas.push(`${tela.caminho} dia: "${quem}" focado atrás de barra fixa`);
          }
          // o Mês, com os agendamentos da fixture nas células
          if (tela.caminho === "/admin/agenda") {
            await abrirAbaDaAgenda(page, "Mês");
            await expect(page.getByRole("button", { name: /^Dia \d+ ?: \d+/ }).first()).toBeVisible(
              {
                timeout: 30_000,
              },
            );
            await conferirAxe(page, `${tela.caminho} mês ${l.nome} ${tema}`).catch((erro: Error) =>
              problemas.push(
                `${tela.caminho} mês: axe ${erro.message.split("\n").slice(0, 3).join(" ")}`,
              ),
            );
            const mes = await medirTela(page, l.celular);
            if (mes.estouro) problemas.push(`${tela.caminho} mês: rolagem horizontal`);
            for (const f of mes.foraDaTela)
              problemas.push(`${tela.caminho} mês: fora da tela ${f}`);
            for (const a of mes.alvosPequenos)
              problemas.push(`${tela.caminho} mês: toque pequeno ${a}`);
            for (const quem of await focoEncoberto(page))
              problemas.push(`${tela.caminho} mês: "${quem}" focado atrás de barra fixa`);
          }
        }
        expect(problemas).toEqual([]);
      } finally {
        await ctx.close();
      }
    });
