/**
 * Passada de responsividade, contraste e foco das telas de financeiro e relatórios do painel da
 * dona, em 360, 390, 768 e 1280 px, nos dois temas (axe WCAG 2.2 AA, sem estouro lateral,
 * controles de 44 px em toque e foco nunca escondido atrás de barra fixa).
 *
 * Roda por scripts/e2e/agendamento-banco-local.sh, com a semente, a dona de teste e as fixtures
 * painel-do-profissional.sql (agendamentos e comissões) e painel-cadastros.sql.
 */
import type { Page } from "@playwright/test";

import { TELAS_INTERNAS_DA_SOFIA_LIBERADAS } from "../../src/lib/sofia/sofia-telas-internas";
import { abrirContexto, carregarTela, conferirAxe, TEMAS } from "./support/axe";
import { expect, test } from "./support/equipe-de-teste";
import { focoEncoberto } from "./support/foco";
import { LARGURAS_DA_PASSADA, medirTela } from "./support/medidas-de-tela";

// o título de cada tela prova que a medida é da tela pedida
const TELAS = [
  { caminho: "/admin/financeiro", titulo: /^Entradas e saídas/ },
  { caminho: "/admin/financeiro/cartoes", titulo: /^Total por forma de pagamento/ },
  { caminho: "/admin/financeiro/recebimentos", titulo: /^Pagamentos dos clientes/ },
  { caminho: "/admin/comissoes", titulo: /^Comissões/ },
  { caminho: "/admin/metas", titulo: /^Metas da equipe/ },
  { caminho: "/admin/relatorios", titulo: /^Relatórios/ },
  // Satisfação não tem título próprio: o cartão "Promotores" a identifica
  { caminho: "/admin/satisfacao", titulo: /./ },
  { caminho: "/admin/growth", titulo: /Consultor de crescimento/ },
];

// A Sofia no painel fica fechada até o I1 fechar (src/lib/sofia/sofia-telas-internas.ts): a
// rota mostra "Em breve". Cada situação tem a sua medida, e a que não vale agora é PULADA com
// o motivo escrito, nunca apagada.
const SOFIA_IMPACTO = "/admin/sofia-impacto";
const TITULO_SOFIA_FECHADA = /Sofia no WhatsApp: em breve/;
const TITULO_SOFIA_REAL = /^Impacto da IA Sofia/;
const MOTIVO_SOFIA_FECHADA =
  "a chave das telas internas da Sofia está ligada: a tela 'Em breve' não existe mais; a medida da tela real roda no outro teste";
const MOTIVO_SOFIA_REAL =
  "a chave das telas internas da Sofia está desligada (I1 aberto): a rota mostra 'Em breve' e é medida no teste da tela fechada; ligue a chave para medir a tela real";

type Largura = (typeof LARGURAS_DA_PASSADA)[number];
type Tema = (typeof TEMAS)[number];

/** carrega, confere o axe, mede e olha o foco de UMA tela; acumula os problemas */
async function medirUmaTela(
  page: Page,
  l: Largura,
  tema: Tema,
  caminho: string,
  titulo: RegExp,
  problemas: string[],
  /** o que tem de estar na tela antes de medir, quando o título não basta */
  conteudo?: RegExp,
) {
  await carregarTela(page, caminho, titulo, tema);
  if (conteudo) await expect(page.getByRole("main")).toContainText(conteudo);
  // a tela pedida, e não a de erro: o conteúdo principal tem título e não pede nova tentativa
  await expect(page.getByRole("main")).not.toContainText("Algo deu errado");
  if (caminho === "/admin/satisfacao")
    await expect(page.getByText("Promotores").first()).toBeAttached();
  await conferirAxe(page, `${caminho} ${l.nome} ${tema}`).catch((erro: Error) =>
    problemas.push(`${caminho}: axe ${erro.message.split("\n").slice(0, 3).join(" ")}`),
  );
  const m = await medirTela(page, l.celular);
  if (m.estouro) problemas.push(`${caminho}: rolagem horizontal ${JSON.stringify(m.estouro)}`);
  for (const f of m.foraDaTela) problemas.push(`${caminho}: fora da tela ${f}`);
  for (const a of m.alvosPequenos) problemas.push(`${caminho}: toque pequeno ${a}`);
  for (const quem of await focoEncoberto(page))
    problemas.push(`${caminho}: "${quem}" focado atrás de barra fixa`);
}

for (const tema of TEMAS)
  for (const l of LARGURAS_DA_PASSADA)
    test(`admin, financeiro: medidas, contraste e foco, ${l.nome}, ${tema}`, async ({
      browser,
      sessaoDaDona,
    }) => {
      // sete telas numa sessão só (axe, medida e Tab em cada)
      test.setTimeout(600_000);
      const ctx = await abrirContexto(browser, l, tema, { storageState: sessaoDaDona });
      const page = await ctx.newPage();
      const problemas: string[] = [];
      try {
        for (const { caminho, titulo } of TELAS)
          await medirUmaTela(page, l, tema, caminho, titulo, problemas);
        expect(problemas).toEqual([]);
      } finally {
        await ctx.close();
      }
    });

// a tela de metas também a 320 px, a menor largura da WCAG 1.4.10 (refluxo), e sem ninguém
// cadastrado: é a primeira coisa que vê a dona que trabalha sozinha. A semente tem profissional,
// então a resposta de verdade chega com a lista vazia
const CELULAR_320: Largura = { nome: "320px", width: 320, height: 800, celular: true };
const DESKTOP = LARGURAS_DA_PASSADA.at(-1)!;
const SEM_NINGUEM = /Se é você quem atende, cadastre-se também/;
const METAS = [
  { caso: "com equipe", l: CELULAR_320, vazia: false },
  { caso: "sem ninguém", l: CELULAR_320, vazia: true },
  { caso: "sem ninguém", l: DESKTOP, vazia: true },
];
for (const tema of TEMAS)
  for (const { caso, l, vazia } of METAS)
    test(`admin, metas ${caso}: medidas, contraste e foco, ${l.nome}, ${tema}`, async ({
      browser,
      sessaoDaDona,
    }) => {
      test.setTimeout(240_000);
      const ctx = await abrirContexto(browser, l, tema, {
        storageState: sessaoDaDona,
        serviceWorkers: "block",
      });
      const page = await ctx.newPage();
      const problemas: string[] = [];
      let trocadas = 0;
      try {
        if (vazia)
          await page.route("**/rest/v1/rpc/brizu_metas_da_equipe*", async (rota) => {
            const resposta = await rota.fetch();
            const json = {
              ...(await resposta.json()),
              profissionais: [],
              repetiveis: 0,
              bloqueio: null,
            };
            await rota.fulfill({ response: resposta, json });
            trocadas++;
          });
        await medirUmaTela(
          page,
          l,
          tema,
          "/admin/metas",
          /^Metas da equipe/,
          problemas,
          vazia ? SEM_NINGUEM : /A meta é só acompanhamento/,
        );
        // a tela vazia medida é a da resposta trocada, e não uma que o banco devolveu vazia
        if (vazia) expect(trocadas).toBeGreaterThan(0);
        expect(problemas).toEqual([]);
      } finally {
        await ctx.close();
      }
    });

// duas variantes da MESMA medida; a que não vale com a chave de hoje é pulada ANTES de a sessão
// da dona ser montada, com o motivo escrito
const VARIANTES_DA_SOFIA = [
  {
    nome: 'Sofia fechada ("Em breve")',
    liberada: false,
    titulo: TITULO_SOFIA_FECHADA,
    motivo: MOTIVO_SOFIA_FECHADA,
  },
  {
    nome: "Sofia impacto (tela real)",
    liberada: true,
    titulo: TITULO_SOFIA_REAL,
    motivo: MOTIVO_SOFIA_REAL,
  },
];

for (const v of VARIANTES_DA_SOFIA)
  test.describe(`admin, ${v.nome}`, () => {
    test.skip(TELAS_INTERNAS_DA_SOFIA_LIBERADAS !== v.liberada, v.motivo);

    for (const tema of TEMAS)
      for (const l of LARGURAS_DA_PASSADA)
        test(`medidas, contraste e foco, ${l.nome}, ${tema}`, async ({ browser, sessaoDaDona }) => {
          test.setTimeout(240_000);
          const ctx = await abrirContexto(browser, l, tema, { storageState: sessaoDaDona });
          const page = await ctx.newPage();
          const problemas: string[] = [];
          try {
            await medirUmaTela(page, l, tema, SOFIA_IMPACTO, v.titulo, problemas);
            if (!v.liberada) {
              // a tela fechada não mostra o painel de impacto nem o status da IA
              await expect(page.getByRole("main")).not.toContainText(
                /Conectad|OpenAI|Impacto da IA|Respostas automáticas/,
              );
            }
            expect(problemas).toEqual([]);
          } finally {
            await ctx.close();
          }
        });
  });
