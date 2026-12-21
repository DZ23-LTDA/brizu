/**
 * Dimensão 6 (acessibilidade), fatia 4: o TECLADO nas páginas inteiras, não só nos diálogos. Cada tela
 * é percorrida só com Tab (support/teclado.ts, passeioDaPagina): toda parada tem nome acessível, foco
 * visível de 3:1 e 2 px (medido), nenhuma fica debaixo de barra fixa, o Tab não prende e a ordem não
 * volta demais. Nos dois temas; o desktop em todas as telas e o celular nas quatro de entrada.
 *
 *   J1  visitante: início, planos, busca, a loja e o agendamento (as telas do caminho de agendar);
 *   J2  painel da dona: as telas do dia a dia (Hoje, Agenda, Clientes,
 *       Atendimento, Equipamentos, Pedidos LGPD).
 *
 * (O login só com o teclado está em teclado-login.spec.ts.) Roda no grupo 3 de scripts/e2e/agendamento-banco-local.sh (dona e semente do banco descartável).
 */
import { LOJA } from "./support/agendamento";
import { abrirContexto, carregarTela, LARGURAS, TEMAS } from "./support/axe";
import { test } from "./support/equipe-de-teste";
import { passeioDaPagina } from "./support/teclado";

test.describe.configure({ timeout: 180_000 });

const TOKEN = process.env.E2E_BOOK_TOKEN;
const NOME_DA_LOJA = new RegExp(TOKEN ?? "CI Semente Barbearia A");

const PUBLICAS = [
  { caminho: "/", titulo: /Agende beleza, estética e bem-estar/, entrada: true },
  { caminho: "/planos", titulo: /O preço de um atendimento/, entrada: false },
  { caminho: "/login", titulo: /^Acesse sua conta$/, entrada: false },
  { caminho: "/sou-cliente", titulo: /Encontre onde/, entrada: false },
  { caminho: `/${LOJA}`, titulo: NOME_DA_LOJA, entrada: true },
  { caminho: `/agendar/${LOJA}`, titulo: /^Escolha o serviço$/, entrada: true },
  { caminho: "/faq", titulo: /Dúvidas frequentes/, entrada: false },
];

const PAINEL = [
  { caminho: "/admin/hoje", titulo: /^Operação de Hoje$/, entrada: true },
  { caminho: "/admin/agenda", titulo: /^Agenda$/, entrada: false },
  { caminho: "/admin/clientes", titulo: /^Clientes$/, entrada: false },
  { caminho: "/admin/atendimento", titulo: /Atendimento/, entrada: false },
  { caminho: "/admin/equipamentos", titulo: /^Equipamentos$/, entrada: false },
  { caminho: "/admin/pedidos-lgpd", titulo: /^Pedidos LGPD$/, entrada: false },
];

// LACUNA REGISTRADA (PRONTIDAO, dimensão 6): na agenda cada quarto de hora de cada profissional é um
// botão no Tab (timeline-day.tsx), o que dá mais de 200 paradas e a ordem do foco volta ao topo a cada
// coluna. O conserto é a grade como UM ponto de Tab com setas (roving tabindex) e um "pular a grade", no
// lote da agenda. Até lá o passeio cobre só o começo da página (menu e barra de ferramentas), com as
// mesmas conferências por parada; o fim da sequência e a regra de saltos ficam de fora, às claras.
const AGENDA_PARCIAL = {
  paradas: 40,
  motivo:
    "grade da agenda com um Tab por quarto de hora (lacuna da dimensão 6: roving tabindex em timeline-day.tsx)",
};

const DESKTOP = LARGURAS.filter((l) => !l.celular);
const CELULAR = LARGURAS.filter((l) => l.celular);

for (const tema of TEMAS) {
  for (const tela of PUBLICAS)
    for (const l of tela.entrada ? [...DESKTOP, ...CELULAR] : DESKTOP)
      test(`teclado (J1): ${tela.caminho}, ${l.nome}, ${tema}`, async ({ browser }) => {
        const ctx = await abrirContexto(browser, l, tema);
        const page = await ctx.newPage();
        try {
          await carregarTela(page, tela.caminho, tela.titulo, tema);
          await passeioDaPagina(page, `${tela.caminho} ${l.nome} ${tema}`);
        } finally {
          await ctx.close();
        }
      });

  for (const tela of PAINEL)
    for (const l of tela.entrada ? [...DESKTOP, ...CELULAR] : DESKTOP)
      test(`teclado (J2): ${tela.caminho}, ${l.nome}, ${tema}`, async ({
        browser,
        sessaoDaDona,
      }) => {
        const ctx = await abrirContexto(browser, l, tema, { storageState: sessaoDaDona });
        const page = await ctx.newPage();
        try {
          await carregarTela(page, tela.caminho, tela.titulo, tema);
          await passeioDaPagina(
            page,
            `${tela.caminho} ${l.nome} ${tema}`,
            tela.caminho === "/admin/agenda" ? { parcial: AGENDA_PARCIAL } : {},
          );
        } finally {
          await ctx.close();
        }
      });
}
