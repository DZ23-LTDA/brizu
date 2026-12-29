/**
 * Dimensão 6 (acessibilidade), fatia 3b: as telas LOGADAS que ainda não tinham varredura, com a dona
 * da semente (sessaoDaDona), nos dois temas, em 390 e 1280 px, WCAG 2.2 AA (axe):
 *   /configurar (1º passo e o passo do Google), /conta/excluir (só abre a tela; não exclui),
 *   /conta/segundo-fator (o convite; não cadastra o fator), /conta/suporte, /checkout (só abre; não vai à Stripe),
 *   /admin/pedidos-lgpd, /admin/checkin-qr/<agendamento da semente> e a conversa da
 *   Sofia, que hoje mostra "em breve" (I1/F2).
 * A tela de escolha de contexto e /admin/blog (só o super_admin abre) seguem em PENDENTES
 * (rotas-do-app.ts), com o motivo.
 *
 * Roda no grupo 3 de scripts/e2e/agendamento-banco-local.sh. O agendamento do cartaz de QR vem de
 * E2E_AGENDAMENTO_ID, que o roteiro lê do banco descartável.
 */
import { abrirContexto, carregarTela, conferirAxe, LARGURAS, TEMAS } from "./support/axe";
import { expect, test } from "./support/equipe-de-teste";
import { requireE2EEnv } from "./support/safety";

test.describe.configure({ timeout: 180_000 });

// título próprio de cada tela: um título qualquer aceitaria a tela de erro
const TELAS = [
  { caminho: "/configurar", titulo: /Quando você atende\?/ },
  { caminho: "/configurar?passo=google", titulo: /Agenda e contatos do Google/ },
  { caminho: "/conta/excluir", titulo: /^Excluir minha conta$/ },
  // a dona da semente não tem fator: abre no convite, que não grava nada até o clique
  { caminho: "/conta/segundo-fator", titulo: /^Ligue o segundo fator$/ },
  { caminho: "/conta/suporte", titulo: /^Acessos do suporte$/ },
  // a dona tem uma empresa só: o plano e o ciclo vêm do padrão; a tela só abre (não vai à Stripe)
  { caminho: "/checkout", titulo: /^Assinar / },
  { caminho: "/admin/pedidos-lgpd", titulo: /^Pedidos LGPD$/ },
  // hoje "em breve": o spec cresce junto quando as telas internas da Sofia reabrirem
  { caminho: "/admin/sofia/conversa-que-nao-existe-axe", titulo: /Sofia no WhatsApp: em breve/ },
];

for (const l of LARGURAS)
  for (const tema of TEMAS) {
    for (const tela of TELAS)
      test(`axe logado: ${tela.caminho}, ${l.nome}, ${tema}`, async ({ browser, sessaoDaDona }) => {
        const ctx = await abrirContexto(browser, l, tema, { storageState: sessaoDaDona });
        const page = await ctx.newPage();
        try {
          await carregarTela(page, tela.caminho, tela.titulo, tema);
          await conferirAxe(page, `${tela.caminho} ${l.nome} ${tema}`);
        } finally {
          await ctx.close();
        }
      });

    test(`axe logado: cartaz do QR de chegada, ${l.nome}, ${tema}`, async ({
      browser,
      sessaoDaDona,
    }) => {
      const id = requireE2EEnv("E2E_AGENDAMENTO_ID");
      const ctx = await abrirContexto(browser, l, tema, { storageState: sessaoDaDona });
      const page = await ctx.newPage();
      try {
        // o h1 é o nome da loja do agendamento: qualquer título não vazio (a recusa não tem h1)
        await carregarTela(page, `/admin/checkin-qr/${id}`, /./, tema);
        // a página de "não encontrado" também tem h1: o que prova o cartaz é o texto dele e o QR
        await expect(
          page.getByText("Aponte a câmera do celular para confirmar sua chegada."),
        ).toBeVisible();
        await expect(page.getByRole("img", { name: "QR de chegada do horário" })).toBeVisible();
        await conferirAxe(page, `checkin-qr ${l.nome} ${tema}`);
      } finally {
        await ctx.close();
      }
    });
  }
