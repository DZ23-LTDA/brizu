/**
 * WCAG 2.2 AA (axe-core) nas telas públicas que não leem o banco, nos dois
 * temas, em 390 px e 1280 px. Roda no job contraste-e2e do CI. As telas que
 * precisam de banco (loja, agendamento, painel) têm spec próprio.
 */
import { expect, test } from "@playwright/test";

import { abrirContexto, carregarTela, conferirAxe, LARGURAS, TEMAS } from "./support/axe";
import { esperarBotao } from "./support/botao-de-suporte";
import { LARGURAS_DA_PASSADA, medirTela } from "./support/medidas-de-tela";

// título próprio de cada tela: um título qualquer aceitaria a tela de erro. A
// busca (/sou-cliente) lê o banco e fica no spec das telas com banco
const TELAS = [
  { caminho: "/", titulo: /Brizu: salão, barbearia, estética e bem-estar/ },
  { caminho: "/planos", titulo: /O preço de um atendimento/ },
  { caminho: "/funcionalidades", titulo: /Menos falta/ },
  { caminho: "/sobre", titulo: /Sinal via Pix e lembretes no WhatsApp/ },
  // G4: a Política explica a remoção do perfil não reivindicado e o prazo
  { caminho: "/politica", titulo: /Política de Privacidade/ },
  // o h1 é o título do formulário, em toda largura (o painel, só de lg em diante, usa h2)
  { caminho: "/login", titulo: /^Acesse sua conta$/ },
  { caminho: "/termos", titulo: /^Termos de Uso$/ },
  { caminho: "/lgpd", titulo: /^LGPD/ },
  { caminho: "/excluir-conta", titulo: /^Excluir sua conta/ },
  { caminho: "/contato", titulo: /ajudar seu negócio/ },
  { caminho: "/faq", titulo: /Dúvidas frequentes/ },
  { caminho: "/ajuda", titulo: /^Central de Ajuda$/ },
  // sem o link do e-mail, a tela de recuperação espera 5 s e avisa que o link não vale
  { caminho: "/reset-password", titulo: /Redefinir senha/ },
  { caminho: "/auth/recuperar-conta", titulo: /Perdi o acesso ao meu e-mail/ },
  // sem o que vem no link do aviso, as três dizem que ele não vale; os formulários têm teste próprio
  { caminho: "/auth/cancelar-resgate", titulo: /O link veio incompleto/ },
  { caminho: "/auth/email-da-conta", titulo: /Este link não vale mais/ },
  { caminho: "/auth/concluir-resgate", titulo: /Este link não vale mais/ },
  // com um link qualquer depois do #: a tela só pergunta ao Auth no toque
  { caminho: "/auth/senha-nova#prova", titulo: /^Recuperar a conta$/ },
  { caminho: "/auth/entrar-pelo-link#prova", titulo: /^Entrar no Brizu$/ },
  { caminho: "/sem-acesso", titulo: /não tem acesso a esta área/ },
];

// tela, tema e percurso da página: mais que os 30 s padrão numa máquina carregada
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

// passada visual: nada passa da borda lateral e, em aparelho de toque, todo controle tem 44 px
for (const tela of TELAS)
  for (const l of LARGURAS_DA_PASSADA)
    for (const tema of TEMAS) {
      test(`medidas: ${tela.caminho}, ${l.nome}, ${tema}`, async ({ browser }) => {
        const ctx = await abrirContexto(browser, l, tema);
        const page = await ctx.newPage();
        try {
          await carregarTela(page, tela.caminho, tela.titulo, tema);
          const m = await medirTela(page, l.celular);
          expect(m.estouro, "barra de rolagem horizontal").toBeNull();
          expect(m.foraDaTela, "elementos fora da tela").toEqual([]);
          expect(m.alvosPequenos, "controles com menos de 44 px").toEqual([]);
        } finally {
          await ctx.close();
        }
      });
    }

// o botão de suporte (WhatsApp) fica nas páginas públicas: com ele na tela (entra depois de 3 s)
// a página segue sem violação de acessibilidade
for (const caminho of ["/", "/planos"])
  for (const l of LARGURAS)
    for (const tema of TEMAS) {
      test(`com o botão de suporte: ${caminho}, ${l.nome}, ${tema}`, async ({ browser }) => {
        const ctx = await abrirContexto(browser, l, tema);
        const page = await ctx.newPage();
        try {
          const tela = TELAS.find((t) => t.caminho === caminho)!;
          await carregarTela(page, caminho, tela.titulo, tema);
          await esperarBotao(page);
          await conferirAxe(page, `${caminho} com o botão de suporte ${l.nome} ${tema}`);
        } finally {
          await ctx.close();
        }
      });
    }
