/**
 * Acessibilidade do CLIENTE FINAL: a página da loja, o agendamento inteiro até a
 * confirmação, o link do horário e a área /app (axe WCAG 2.2 AA e percurso só
 * com o teclado).
 *
 * Roda por scripts/e2e/agendamento-banco-local.sh, depois do e2e do agendamento
 * (o cliente comum já tem uma reserva, que o último teste cancela).
 */
import { expect, test, type Locator, type Page } from "@playwright/test";

import { LOJA } from "./support/agendamento";
import { abrirContexto, carregarTela, conferirAxe, LARGURAS, TEMAS } from "./support/axe";
import {
  AREA_SEGURA_IPHONE,
  BOTAO_DE_SUPORTE,
  esperarBotao,
  LARGURAS_DO_BOTAO,
  medirBotao,
  simularAreaSegura,
} from "./support/botao-de-suporte";
import { entrar } from "./support/equipe-de-teste";
import { focoEncoberto } from "./support/foco";
import { LARGURAS_DA_PASSADA, medirTela } from "./support/medidas-de-tela";
import { assertMutableE2ETarget, requireE2EEnv } from "./support/safety";

test.describe.configure({ mode: "serial", timeout: 240_000 });

/** Aperta Tab até o foco chegar ao alvo, como faz quem não usa mouse. */
async function tabAte(page: Page, alvo: Locator, passos = 60) {
  await expect(alvo).toBeVisible({ timeout: 30_000 });
  // botão ainda desativado (ex.: consultando a previsão) não entra no Tab
  await expect(alvo).toBeEnabled({ timeout: 30_000 });
  for (let i = 0; i < passos; i += 1) {
    await page.keyboard.press("Tab");
    if (await alvo.evaluate((el) => el === document.activeElement)) return;
  }
  throw new Error(`o Tab não chegou a ${alvo} em ${passos} passos`);
}

const tituloAtual = (page: Page) =>
  page.getByRole("main").getByRole("heading", { level: 1 }).last();

for (const tema of TEMAS)
  for (const l of LARGURAS)
    test(`cliente visitante: da loja à confirmação só com teclado, ${l.nome}, ${tema}`, async ({
      browser,
    }) => {
      assertMutableE2ETarget("public booking by keyboard");
      const token = requireE2EEnv("E2E_BOOK_TOKEN");
      // uma reserva de verdade por execução basta; as outras telas param antes dela
      const reservar = tema === "light" && l.celular;
      const ctx = await abrirContexto(browser, l, tema);
      const page = await ctx.newPage();
      const axe = (etapa: string) => conferirAxe(page, `agendar ${etapa} ${l.nome} ${tema}`);
      try {
        await carregarTela(page, `/${LOJA}`, new RegExp(token), tema);
        await tabAte(page, page.getByRole("link", { name: /agendar/i }).first());
        await page.keyboard.press("Enter");
        await expect(page).toHaveURL(new RegExp(`/agendar/${LOJA}`));
        await expect(tituloAtual(page)).toHaveText("Escolha o serviço");
        await expect(page.locator(".animate-spin, .animate-pulse")).toHaveCount(0, {
          timeout: 30_000,
        });
        await axe("serviço");

        await tabAte(page, page.getByRole("button", { name: /Corte da semente/i }).first());
        await page.keyboard.press("Enter");
        await expect(tituloAtual(page)).toBeFocused();
        const profissional = page.getByRole("button", { name: /\(dona\)/i }).first();
        if (await profissional.isVisible()) {
          await axe("profissional");
          await tabAte(page, profissional);
          await page.keyboard.press("Enter");
        }
        await expect(tituloAtual(page)).toHaveText(/escolha a data/i);
        await expect(tituloAtual(page)).toBeFocused();
        await axe("data");

        // o quinto dia: longe das reservas semeadas pela fixture
        const dias = tituloAtual(page).locator("..").getByRole("button");
        await tabAte(page, dias.nth(5));
        await page.keyboard.press("Enter");
        const horario = page.getByRole("button", { name: /^\d{2}:\d{2}$/ }).first();
        await expect(horario).toBeVisible({ timeout: 30_000 });
        await axe("horário");
        await tabAte(page, horario);
        await page.keyboard.press("Enter");

        const nome = page.getByLabel(/^nome$/i);
        await expect(nome).toBeVisible({ timeout: 30_000 });
        await expect(tituloAtual(page)).toBeFocused();
        // o axe só mede com o botão já ativo: no meio da ativação o contraste é o de desativado
        await expect(page.getByRole("button", { name: /finalizar agendamento/i })).toBeEnabled({
          timeout: 30_000,
        });
        await axe("dados");
        // envio vazio: o foco vai ao campo a corrigir e ele se declara inválido
        const finalizar = page.getByRole("button", { name: /finalizar agendamento/i });
        await tabAte(page, finalizar);
        await page.keyboard.press("Enter");
        await expect(nome).toBeFocused();
        await expect(nome).toHaveAttribute("aria-invalid", "true");
        await axe("dados com erro");
        if (!reservar) return;

        await page.keyboard.type("Cliente Teclado");
        await tabAte(page, page.getByLabel(/^telefone$/i), 5);
        await page.keyboard.type("61977776666");
        await tabAte(page, finalizar);
        await page.keyboard.press("Enter");
        const pronto = page.getByRole("heading", { name: /agendamento (solicitado|confirmado)/i });
        await expect(pronto).toBeVisible({ timeout: 30_000 });
        await expect(pronto).toBeFocused();
        await axe("confirmação");
      } finally {
        await ctx.close();
      }
    });

for (const tema of TEMAS)
  test(`link do horário: ver, confirmar, remarcar e cancelar só com teclado, ${tema}`, async ({
    browser,
  }) => {
    assertMutableE2ETarget("confirm and cancel by the public link");
    // o executor cria o link para uma reserva da semente (só o hash vai ao banco)
    const chave = requireE2EEnv("E2E_LINK_TOKEN");
    // computador primeiro: no celular o horário é cancelado, e o link muda de tela
    for (const l of [...LARGURAS].reverse()) {
      const ctx = await abrirContexto(browser, l, tema);
      const page = await ctx.newPage();
      // "horários" e "remarcar" são simulados no navegador: as regras do servidor
      // têm os próprios testes, e aqui se confere a tela (axe e foco). "ver",
      // "confirmar" e "cancelar" vão ao servidor de verdade
      let visto: unknown;
      await page.route("**/api/public/horario", async (rota) => {
        const { acao } = rota.request().postDataJSON() as { acao: string };
        if (acao === "horarios")
          return rota.fulfill({
            json: {
              situacao: "horarios",
              horarios: [{ inicio: "2030-01-07T17:00:00.000Z", rotulo: "14:00" }],
            },
          });
        if (acao === "remarcar") return rota.fulfill({ json: visto });
        const resposta = await rota.fetch();
        const corpo = (await resposta.json()) as { situacao: string };
        if (corpo.situacao === "ok") visto = corpo;
        await rota.fulfill({ response: resposta, json: corpo });
      });
      try {
        await carregarTela(page, "/horario", /^Este link não vale mais$/, tema);
        await conferirAxe(page, `link inválido ${l.nome} ${tema}`);
        // recarrega de verdade: só o que vem depois do "#" não troca a página
        await page.goto("about:blank");
        await carregarTela(page, `/horario#t=${chave}`, /\d{2}:\d{2}/, tema);
        await conferirAxe(page, `link do horário ${l.nome} ${tema}`);
        if (!l.celular) continue;

        const titulo = page.getByRole("heading", { level: 1 });
        // o claro (primeiro) confirma a presença; o escuro já a encontra confirmada
        if (tema === "light") {
          await tabAte(page, page.getByRole("button", { name: "Vou comparecer" }), 8);
          await page.keyboard.press("Enter");
          // há mais de uma região de status (a do aviso de conexão existe vazia em toda página)
          await expect(
            page.getByRole("status").filter({ hasText: "Presença confirmada" }),
          ).toBeVisible();
          await expect(titulo).toBeFocused();
        }
        const remarcar = page.getByRole("button", { name: "Remarcar", exact: true });
        const escolha = page.getByRole("heading", { name: "Escolha o novo horário" });
        await tabAte(page, remarcar, 8);
        await page.keyboard.press("Enter");
        await expect(escolha).toBeFocused();
        const livre = page.getByRole("button", { name: /^\d{2}:\d{2}$/ }).first();
        await expect(page.getByLabel("Nova data")).toBeVisible();
        await expect(page.locator(".animate-spin, .animate-pulse")).toHaveCount(0, {
          timeout: 30_000,
        });
        await conferirAxe(page, `remarcar pelo link ${tema}`);
        // o claro (primeiro) remarca; o escuro só abre e fecha, e depois cancela
        if (tema === "light") {
          await tabAte(page, livre, 8);
          await page.keyboard.press("Enter");
          const pergunta = page.getByRole("alertdialog");
          await expect(pergunta).toBeVisible();
          await conferirAxe(page, `confirmar novo horário ${tema}`);
          await page.keyboard.press("Escape");
          await expect(livre).toBeFocused();
          await page.keyboard.press("Enter");
          await tabAte(page, pergunta.getByRole("button", { name: "Remarcar" }), 4);
          await page.keyboard.press("Enter");
          await expect(page.getByText("Horário remarcado. Até lá!")).toBeVisible({
            timeout: 30_000,
          });
          await expect(titulo).toBeFocused();
        } else {
          await tabAte(page, page.getByRole("button", { name: "Manter o horário atual" }), 40);
          await page.keyboard.press("Enter");
          await expect(remarcar).toBeFocused();
        }

        const cancelar = page.getByRole("button", { name: "Cancelar horário" });
        await tabAte(page, cancelar, 8);
        await page.keyboard.press("Enter");
        const aviso = page.getByRole("alertdialog");
        await expect(aviso).toBeVisible();
        await conferirAxe(page, `cancelar pelo link ${tema}`);
        await page.keyboard.press("Escape");
        await expect(cancelar).toBeFocused();
        if (tema === "light") continue;

        await page.keyboard.press("Enter");
        await tabAte(page, aviso.getByRole("button", { name: "Cancelar horário" }), 4);
        await page.keyboard.press("Enter");
        await expect(titulo).toHaveText("Horário cancelado", { timeout: 30_000 });
        await expect(titulo).toBeFocused();
        await conferirAxe(page, `cancelado pelo link ${tema}`);
      } finally {
        await ctx.close();
      }
    }
  });

const AREA = [
  { caminho: "/app", titulo: /^Próximos agendamentos$/, aba: "Início" },
  { caminho: "/app/agendar", titulo: /./, aba: "Agendar" },
  { caminho: "/app/historico", titulo: /./, aba: "Histórico" },
  { caminho: "/app/pacotes", titulo: /./, aba: "Pacotes" },
  { caminho: "/app/fidelidade", titulo: /./, aba: "Fidelidade" },
  { caminho: "/app/perfil", titulo: /^Perfil$/, aba: "Perfil" },
  { caminho: "/app/pontos", titulo: /./, aba: null },
];

async function entrarComoCliente(page: Page) {
  await entrar(
    page,
    requireE2EEnv("E2E_CLIENTE_EMAIL"),
    requireE2EEnv("E2E_CLIENTE_SENHA"),
    /minha conta/i,
  );
}

for (const tema of TEMAS)
  for (const l of LARGURAS)
    test(`área do cliente: axe, aba atual e foco visível, ${l.nome}, ${tema}`, async ({
      browser,
    }) => {
      const ctx = await abrirContexto(browser, l, tema);
      const page = await ctx.newPage();
      const falhas: string[] = [];
      try {
        await entrarComoCliente(page);
        for (const tela of AREA) {
          await carregarTela(page, tela.caminho, tela.titulo, tema);
          await conferirAxe(page, `${tela.caminho} ${l.nome} ${tema}`);
          // uma aba só se declara como a atual (o leitor de tela anuncia "página atual")
          const atuais = await page
            .getByRole("navigation", { name: "Minha conta" })
            .locator("[aria-current=page]")
            .allInnerTexts();
          expect(atuais, tela.caminho).toEqual(tela.aba ? [tela.aba] : []);
          for (const quem of await focoEncoberto(page))
            falhas.push(`${tela.caminho}: "${quem}" focado atrás de barra fixa`);
        }
        expect(falhas).toEqual([]);
      } finally {
        await ctx.close();
      }
    });

// passada de responsividade e contraste da área do cliente inteira (as sete abas e as telas de
// retorno do pagamento), em 4 larguras e 2 temas: sem estouro lateral, controles de 44 px em
// toque e axe (contraste AA) até em 360 e 768 px, onde o axe acima não roda
const TELAS_DE_PAGAMENTO = [
  { caminho: "/app/pagamento/falha", titulo: /^Pagamento não concluído$/ },
  { caminho: "/app/pagamento/pendente", titulo: /^Pagamento em análise$/ },
  // sem os parâmetros da sessão de pagamento: a tela não afirma nada e indica onde conferir o plano
  { caminho: "/app/pagamento/sucesso", titulo: /^Ainda não confirmamos$/ },
];

for (const tema of TEMAS)
  for (const l of LARGURAS_DA_PASSADA)
    test(`área do cliente: medidas e contraste, ${l.nome}, ${tema}`, async ({ browser }) => {
      // nove telas numa sessão só (axe + medida em cada): mais que os 240 s do arquivo numa
      // máquina carregada
      test.setTimeout(480_000);
      const ctx = await abrirContexto(browser, l, tema);
      const page = await ctx.newPage();
      const problemas: string[] = [];
      try {
        await entrarComoCliente(page);
        for (const tela of [...AREA, ...TELAS_DE_PAGAMENTO]) {
          await carregarTela(page, tela.caminho, tela.titulo, tema);
          await conferirAxe(page, `medidas ${tela.caminho} ${l.nome} ${tema}`);
          // com os dados da fixture as barras existem: sem elas a medida não provaria nada. Em
          // /app/fidelidade é 1: a dos pontos até a recompensa, na lista da loja (a próxima
          // recompensa é marcada na própria lista, sem repetir a barra num cartão à parte). A
          // barra do nível seguinte saiu: nenhuma função do banco sobe o nível ainda
          const barras = ({ "/app/fidelidade": 1 } as Record<string, number>)[tela.caminho];
          if (barras) await expect(page.getByRole("progressbar")).toHaveCount(barras);
          const m = await medirTela(page, l.celular);
          if (m.estouro)
            problemas.push(
              `${tela.caminho}: barra de rolagem horizontal ${JSON.stringify(m.estouro)}`,
            );
          for (const f of m.foraDaTela) problemas.push(`${tela.caminho}: fora da tela ${f}`);
          for (const a of m.alvosPequenos) problemas.push(`${tela.caminho}: toque pequeno ${a}`);
        }
        expect(problemas).toEqual([]);
      } finally {
        await ctx.close();
      }
    });

// número que já tinha conta (20261124003565): o cartão só aparece em aparelho a confirmar, e a resposta do banco é trocada
// aqui. O servidor de verdade recusa, porque a conta do teste não é essa; a etapa do código está em tests/dom
for (const tema of TEMAS)
  test(`perfil, aparelho a confirmar: começar uma conta nova pelo teclado, ${tema}`, async ({
    browser,
  }) => {
    const l = LARGURAS[0];
    const ctx = await abrirContexto(browser, l, tema, { serviceWorkers: "block" });
    const page = await ctx.newPage();
    const medir = async (etapa: string) => {
      await conferirAxe(page, `conta nova, ${etapa}, ${tema}`);
      const m = await medirTela(page, l.celular);
      expect({ ...m, etapa }).toMatchObject({ estouro: null, foraDaTela: [], alvosPequenos: [] });
      expect(await focoEncoberto(page), etapa).toEqual([]);
    };
    try {
      await entrarComoCliente(page);
      await page.route("**/rest/v1/rpc/brizu_meu_aparelho*", (rota) =>
        rota.fulfill({ json: { a_confirmar: true, novos: [], fichas_passadas: [] } }),
      );
      await carregarTela(page, "/app/perfil", /^Perfil$/, tema);
      const abrir = page.getByRole("button", { name: "Começar uma conta nova" });
      await abrir.focus();
      await page.keyboard.press("Enter");
      await expect(page.getByRole("heading", { name: "Começar uma conta nova" })).toBeFocused();
      const enviar = page.getByRole("button", { name: "Enviar o código" });
      await tabAte(page, enviar);
      // a medida do foco percorre a página inteira e tira o foco do lugar
      await medir("explicação");
      await enviar.focus();
      await page.keyboard.press("Enter");
      await expect(page.locator("#codigo-do-aparelho").getByRole("alert")).toBeVisible();
      await medir("recusa");
      await page.getByRole("button", { name: "Voltar", exact: true }).focus();
      await page.keyboard.press("Enter");
      await expect(abrir).toBeFocused();
    } finally {
      await ctx.close();
    }
  });

// cadastro da empresa (/comecar), visto por quem ainda não tem loja: o cliente comum
for (const tema of TEMAS)
  for (const l of LARGURAS_DA_PASSADA)
    test(`cadastro da empresa: medidas e contraste, ${l.nome}, ${tema}`, async ({ browser }) => {
      const ctx = await abrirContexto(browser, l, tema);
      const page = await ctx.newPage();
      try {
        await entrarComoCliente(page);
        await carregarTela(page, "/comecar", /^Crie sua empresa$/, tema);
        await conferirAxe(page, `/comecar ${l.nome} ${tema}`);
        const m = await medirTela(page, l.celular);
        expect(m.estouro, "barra de rolagem horizontal").toBeNull();
        expect(m.foraDaTela, "elementos fora da tela").toEqual([]);
        expect(m.alvosPequenos, "controles com menos de 44 px").toEqual([]);
      } finally {
        await ctx.close();
      }
    });

// o botão de suporte (WhatsApp) fica no canto de toda tela: na conta do cliente a barra de
// abas está fixa no rodapé, e ele precisa ficar acima dela em qualquer largura
for (const l of LARGURAS_DO_BOTAO)
  test(`área do cliente: o botão de suporte não cobre a barra de abas, ${l.nome}`, async ({
    browser,
  }) => {
    const ctx = await abrirContexto(browser, l, "light");
    const page = await ctx.newPage();
    try {
      await entrarComoCliente(page);
      for (const tela of AREA) {
        await carregarTela(page, tela.caminho, tela.titulo, "light");
        await esperarBotao(page);
        const m = await medirBotao(page, 'nav[aria-label="Minha conta"] a');
        expect(m.outros, `${tela.caminho}: as seis abas`).toHaveLength(6);
        expect(m.cobre, `${tela.caminho} ${l.nome}: abas cobertas`).toEqual([]);
        const topoDasAbas = Math.min(...m.outros.map((o) => o.caixa.top));
        expect(
          topoDasAbas - m.botao.bottom,
          `${tela.caminho}: folga até as abas`,
        ).toBeGreaterThanOrEqual(8);
        // no fim da página nada fica escondido atrás do botão
        const folgaNoFim = await page.evaluate(
          ({ botao }) => {
            window.scrollTo(0, document.documentElement.scrollHeight);
            const topo = document.querySelector(botao)!.getBoundingClientRect().top;
            const baseDoConteudo = Math.max(
              0,
              ...[...document.querySelectorAll("main *")].map(
                (e) => e.getBoundingClientRect().bottom,
              ),
            );
            return topo - baseDoConteudo;
          },
          { botao: BOTAO_DE_SUPORTE },
        );
        expect(folgaNoFim, `${tela.caminho}: folga do fim da página`).toBeGreaterThanOrEqual(8);
      }
      // com o botão na tela (ele só entra depois de 3 s), a tela segue sem violação
      await carregarTela(page, "/app/perfil", /^Perfil$/, "light");
      await esperarBotao(page);
      await conferirAxe(page, `/app/perfil com o botão de suporte ${l.nome}`);
    } finally {
      await ctx.close();
    }
  });

// iPhone em tela cheia: a barra de início do sistema fica sobre o rodapé. As abas e o botão
// têm de ficar acima dela, e o botão continua acima das abas
test("área do cliente: com a área segura do iPhone, abas e botão ficam acima da barra de início", async ({
  browser,
}) => {
  const ctx = await abrirContexto(browser, LARGURAS[0], "light");
  const page = await ctx.newPage();
  try {
    await entrarComoCliente(page);
    await simularAreaSegura(page, AREA_SEGURA_IPHONE);
    await carregarTela(page, "/app/perfil", /^Perfil$/, "light");
    await esperarBotao(page);
    const m = await medirBotao(page, 'nav[aria-label="Minha conta"] a');
    const limite = m.altura - AREA_SEGURA_IPHONE;

    for (const aba of m.outros)
      expect(aba.caixa.bottom, `a aba ${aba.nome} entrou na barra de início`).toBeLessThanOrEqual(
        limite,
      );
    expect(m.cobre).toEqual([]);
    expect(m.botao.bottom).toBeLessThanOrEqual(limite);
  } finally {
    await ctx.close();
  }
});

for (const tema of TEMAS)
  test(`área do cliente: remarcar e cancelar só com teclado, ${tema}`, async ({ browser }) => {
    assertMutableE2ETarget("cancel own appointment by keyboard");
    const ctx = await abrirContexto(browser, LARGURAS[0], tema);
    const page = await ctx.newPage();
    try {
      await entrarComoCliente(page);
      await carregarTela(page, "/app", /^Próximos agendamentos$/, tema);
      const remarcar = page.getByTestId("btn-remarcar").first();
      await tabAte(page, remarcar);
      await page.keyboard.press("Enter");
      const janela = page.getByRole("dialog");
      await expect(janela).toBeVisible();
      await expect(janela.locator(".animate-spin, .animate-pulse")).toHaveCount(0, {
        timeout: 30_000,
      });
      await conferirAxe(page, `remarcar ${tema}`);
      await page.keyboard.press("Escape");
      await expect(remarcar).toBeFocused();

      const cancelar = page.getByTestId("btn-cancelar").first();
      await tabAte(page, cancelar, 3);
      await page.keyboard.press("Enter");
      await expect(janela).toBeVisible();
      await expect(janela.locator(".animate-spin, .animate-pulse")).toHaveCount(0, {
        timeout: 30_000,
      });
      await conferirAxe(page, `cancelar ${tema}`);
      // a reserva é uma: o tema claro (primeiro) só abre e fecha; o escuro cancela
      if (tema === "light") {
        await page.keyboard.press("Escape");
        await expect(cancelar).toBeFocused();
        return;
      }
      await tabAte(page, page.getByTestId("btn-confirmar-cancelamento"), 6);
      await page.keyboard.press("Enter");
      await expect(janela).toBeHidden({ timeout: 30_000 });
      // o cartão sai da lista: o foco não pode cair no vazio
      await expect(page.locator(":focus")).toHaveCount(1);
      await expect(page.getByRole("main")).toContainText(/próximos agendamentos/i);
      await expect
        .poll(() => page.evaluate(() => document.activeElement?.tagName))
        .not.toBe("BODY");
    } finally {
      await ctx.close();
    }
  });
