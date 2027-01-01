/**
 * Dimensão 6 (acessibilidade), fatia 3a e 5: as páginas PÚBLICAS que leem dado (banco ou token), nos
 * estados que o banco descartável permite: a busca por lugar com a semente, o check-in com token que
 * não existe, o pagamento aberto sem o agendamento no navegador, o convite e o artigo que não existem,
 * e a lista e o artigo do blog com o post da fixture blog-publicado.sql. WCAG 2.2 AA (axe), nos dois
 * temas, em 390 e 1280 px; sem login.
 *
 * Roda no grupo 3 de scripts/e2e/agendamento-banco-local.sh (a semente tem lojas em Brasília, DF).
 */
import { test } from "@playwright/test";

import { abrirContexto, carregarTela, conferirAxe, LARGURAS, TEMAS } from "./support/axe";

// título próprio de cada tela: um título qualquer aceitaria a tela de erro
const TELAS = [
  { caminho: "/buscar/df/brasilia", titulo: /Beleza e bem-estar em/ },
  { caminho: "/sou-cliente/brasilia", titulo: /Beleza e bem-estar em/ },
  { caminho: "/sou-cliente/uf/df", titulo: /Beleza e bem-estar em/ },
  // token que não existe: a tela de recusa, sem dado de agendamento
  { caminho: "/checkin/token-que-nao-existe-axe", titulo: /^Este link de chegada não vale mais$/ },
  // sem o agendamento neste navegador (nada guardado): a orientação para reabrir pelo mesmo aparelho
  { caminho: "/agendamento/pagamento", titulo: /Abra o pagamento pelo mesmo navegador/ },
  { caminho: "/blog/artigo-que-nao-existe-axe", titulo: /Artigo não encontrado/ },
  // com o post publicado da fixture (tests/e2e/fixtures/blog-publicado.sql): a lista e o artigo
  { caminho: "/blog", titulo: /Conhecimento para negócios de beleza e bem-estar/ },
  { caminho: "/blog/post-de-teste-axe", titulo: /^Post de teste do axe$/ },
  // convite de reivindicação que não existe: a tela de recusa, sem dizer se há loja com esse nome
  { caminho: "/reivindicar/convite/token-que-nao-existe-axe", titulo: /Convite inválido/ },
  // convite de equipe que não existe: a mesma recusa, sem dizer de que empresa seria
  { caminho: "/empresa/convite/token-que-nao-existe-axe", titulo: /Convite indisponível/ },
];

test.describe.configure({ timeout: 120_000 });

for (const tela of TELAS)
  for (const l of LARGURAS)
    for (const tema of TEMAS) {
      test(`axe: ${tela.caminho}, ${l.nome}, ${tema}`, async ({ browser }) => {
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
