/**
 * Dimensão 6 (acessibilidade), fatia 3a: as páginas PÚBLICAS que leem dado (banco ou token), cada
 * uma no estado que existe sem fixture nova: a busca por lugar com a semente, o check-in com token
 * que não existe, o pagamento aberto sem o agendamento no navegador e o artigo que não existe. As
 * versões com token válido e com post semeado entram na fatia 5. WCAG 2.2 AA (axe), nos dois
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
  { caminho: "/checkin/token-que-nao-existe-axe", titulo: /Check-in inválido/ },
  // sem o agendamento neste navegador (nada guardado): a orientação para reabrir pelo mesmo aparelho
  { caminho: "/agendamento/pagamento", titulo: /Abra o pagamento pelo mesmo navegador/ },
  { caminho: "/blog/artigo-que-nao-existe-axe", titulo: /Artigo não encontrado/ },
  // convite de reivindicação que não existe: a tela de recusa, sem dizer se há loja com esse nome
  { caminho: "/reivindicar/convite/token-que-nao-existe-axe", titulo: /Convite inválido/ },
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
