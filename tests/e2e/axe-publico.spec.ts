/**
 * WCAG 2.2 AA (axe-core) nas telas públicas que não leem o banco, nos dois
 * temas, em 390 px e 1280 px. Roda no job contraste-e2e do CI. As telas que
 * precisam de banco (loja, agendamento, painel) têm spec próprio.
 */
import { test } from "@playwright/test";

import { abrirContexto, carregarTela, conferirAxe, LARGURAS, TEMAS } from "./support/axe";

// título próprio de cada tela: um título qualquer aceitaria a tela de erro. A
// busca (/sou-cliente) lê o banco e fica no spec das telas com banco
const TELAS: Array<{ caminho: string; titulo: RegExp; larguras?: string[] }> = [
  { caminho: "/", titulo: /Agende beleza, estética e bem-estar/ },
  { caminho: "/planos", titulo: /O preço de um atendimento/ },
  { caminho: "/funcionalidades", titulo: /Menos falta/ },
  { caminho: "/sobre", titulo: /Sinal via Pix e lembretes no WhatsApp/ },
  // o painel do negócio (com o h1) só aparece da largura lg em diante
  { caminho: "/login", titulo: /Gestão profissional para negócios/, larguras: ["desktop 1280"] },
];

// largura pedida por nome tem de existir: um nome errado tiraria a tela do teste calado
for (const tela of TELAS)
  for (const nome of tela.larguras ?? [])
    if (!LARGURAS.some((l) => l.nome === nome))
      throw new Error(`largura inexistente em ${tela.caminho}: ${nome}`);

// tela, tema e percurso da página: mais que os 30 s padrão numa máquina carregada
test.describe.configure({ timeout: 120_000 });

for (const tela of TELAS)
  for (const l of LARGURAS.filter((l) => !tela.larguras || tela.larguras.includes(l.nome)))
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
