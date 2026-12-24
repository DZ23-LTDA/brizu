/**
 * WCAG 2.2 AA (axe-core) nas telas que precisam de banco: página da loja,
 * agendamento público e o painel da dona (Hoje, Agenda, Clientes e Atendimento), nos dois temas, em 390 px e 1280 px.
 *
 * Roda por scripts/e2e/agendamento-banco-local.sh, depois do e2e do
 * agendamento e com a mesma semente (loja, dona de teste e reservas): no PC e
 * no job banco-descartavel do CI.
 */
import { abrirAbaDaAgenda, profissionalComCartao } from "./support/abas-da-agenda";
import { LOJA, SERVICO } from "./support/agendamento";
import { abrirContexto, carregarTela, conferirAxe, LARGURAS, TEMAS } from "./support/axe";
import { esperarSemBotao } from "./support/botao-de-suporte";
import { entrar, expect, test } from "./support/equipe-de-teste";
import { LARGURAS_DA_PASSADA, medirTela } from "./support/medidas-de-tela";
import { requireE2EEnv } from "./support/safety";

// nada de exigir variável ao carregar o arquivo: isso derrubaria a listagem da
// suíte inteira. A falta delas reprova dentro do teste.
const TOKEN = process.env.E2E_BOOK_TOKEN;
// o nome da loja traz o token desta execução: prova de que o app lê este banco
const NOME_DA_LOJA = new RegExp(TOKEN ?? "CI Semente Barbearia A");

// a lista da busca: estado + cidade da loja da semente (scripts/ci/semear-banco-descartavel.sql)
const LISTA_DA_BUSCA = "/sou-cliente?uf=DF&cidade=Bras%C3%ADlia&servico=Corte";

const PUBLICAS = [
  { caminho: `/${LOJA}`, titulo: NOME_DA_LOJA },
  { caminho: `/agendar/${LOJA}`, titulo: /^Escolha o serviço$/ },
  // a busca do cliente lê o banco: sem ele mostra a tela de erro. Sem cidade na URL é a
  // tela que pergunta "onde?"; com estado e cidade é a lista (o serviço na URL mantém a
  // lista na tela mesmo que a cidade da semente não tenha resultado para ele)
  { caminho: "/sou-cliente", titulo: /Encontre onde/ },
  { caminho: LISTA_DA_BUSCA, titulo: /Encontre onde/ },
];

const PAINEL = [
  { caminho: "/admin/hoje", titulo: /^Operação de Hoje$/ },
  { caminho: "/admin/agenda", titulo: /^Agenda$/ },
  { caminho: "/admin/clientes", titulo: /^Clientes$/ },
  { caminho: "/admin/atendimento", titulo: /Atendimento/ },
];

// tela, tema e percurso da página: mais que os 30 s padrão numa máquina carregada
test.describe.configure({ timeout: 120_000 });

for (const tela of PUBLICAS)
  for (const l of LARGURAS)
    for (const tema of TEMAS) {
      test(`axe: ${tela.caminho}, ${l.nome}, ${tema}`, async ({ browser }) => {
        requireE2EEnv("E2E_BOOK_TOKEN");
        const ctx = await abrirContexto(browser, l, tema);
        const page = await ctx.newPage();
        try {
          await carregarTela(page, tela.caminho, tela.titulo, tema);
          await conferirAxe(page, `${tela.caminho} ${l.nome} ${tema}`);
          // P2: na busca, os filtros ficam atrás do botão "Filtros" no celular e sempre à
          // vista no desktop; aberto, o painel também passa no axe, e Esc o fecha
          if (tela.caminho === LISTA_DA_BUSCA) {
            const botao = page.getByRole("button", { name: /^Filtros\s*,/ });
            const filtros = page.getByRole("form", { name: "Filtros do catálogo" });
            if (l.celular) {
              await expect(botao).toHaveAttribute("aria-expanded", "false");
              await expect(filtros).toBeHidden();
              await botao.click();
              await expect(filtros).toBeVisible();
              // estado e cidade não são campos do painel: o primeiro é o bairro
              await expect(page.getByLabel("Bairro")).toBeFocused();
              await conferirAxe(page, `${tela.caminho} filtros abertos ${l.nome} ${tema}`);
              await page.keyboard.press("Escape");
              await expect(filtros).toBeHidden();
              await expect(botao).toBeFocused();
            } else {
              // renderizado, mas escondido pelo CSS (md:hidden): includeHidden prova que existe.
              // Com includeHidden o nome calculado inclui também o "(1)" que é só visual
              // (aria-hidden), e esta busca tem um filtro ativo (o serviço; a cidade não conta
              // mais): o nome aqui é "Filtros (1), 1 ativo", e para o leitor de tela continua
              // "Filtros, 1 ativo" (provado em tests/dom/catalogo-filtros-celular.test.tsx)
              const botaoNoDom = page.getByRole("button", {
                name: /^Filtros(\s*\(\d+\))?\s*,/,
                includeHidden: true,
              });
              await expect(botaoNoDom).toHaveCount(1);
              await expect(botaoNoDom).toBeHidden();
              await expect(filtros).toBeVisible();
            }
          }
        } finally {
          await ctx.close();
        }
      });
    }

// a busca do cliente e o convite com endereço inválido leem o banco: a passada de
// responsividade delas fica aqui (/buscar, /saloes e /esteticas só redirecionam para /sou-cliente)
const PUBLICAS_COM_BANCO = [
  { caminho: "/sou-cliente", titulo: /Encontre onde agendar/ },
  { caminho: LISTA_DA_BUSCA, titulo: /Encontre onde agendar/ },
  { caminho: "/ativar/convite-que-nao-existe", titulo: /^Convite indisponível$/ },
];
for (const { caminho, titulo } of PUBLICAS_COM_BANCO)
  for (const l of LARGURAS_DA_PASSADA)
    for (const tema of TEMAS) {
      test(`medidas: ${caminho}, ${l.nome}, ${tema}`, async ({ browser }) => {
        const ctx = await abrirContexto(browser, l, tema);
        const page = await ctx.newPage();
        try {
          await carregarTela(page, caminho, titulo, tema);
          await conferirAxe(page, `medidas ${caminho} ${l.nome} ${tema}`);
          const m = await medirTela(page, l.celular);
          expect(m.estouro, "barra de rolagem horizontal").toBeNull();
          expect(m.foraDaTela, "elementos fora da tela").toEqual([]);
          expect(m.alvosPequenos, "controles com menos de 44 px").toEqual([]);
        } finally {
          await ctx.close();
        }
      });
    }

for (const tela of PAINEL)
  for (const l of LARGURAS)
    for (const tema of TEMAS) {
      test(`axe: ${tela.caminho}, ${l.nome}, ${tema}`, async ({ browser, sessaoDaDona }) => {
        const ctx = await abrirContexto(browser, l, tema, { storageState: sessaoDaDona });
        const page = await ctx.newPage();
        try {
          await carregarTela(page, tela.caminho, tela.titulo, tema);
          // a Agenda abre em hoje; as reservas da semente estão no dia-alvo
          if (tela.caminho === "/admin/agenda") {
            await page.getByLabel("Data").fill(requireE2EEnv("E2E_DIA"));
            await expect(page.getByText("Cliente do horário ocupado").first()).toBeVisible({
              timeout: 30_000,
            });
          }
          // no celular a Agenda abre na Lista (a tela nova): é ela que o axe e a
          // conferência de corte veem primeiro; depois o Dia, que mostra UMA coluna
          // (a do profissional escolhido no seletor) e a Semana, que vira lista por dia
          if (tela.caminho === "/admin/agenda" && l.celular) {
            await expect(page.getByRole("tab", { name: "Lista", exact: true })).toHaveAttribute(
              "aria-selected",
              "true",
              { timeout: 30_000 },
            );
            await expect(page.getByTestId("agenda-lista-appt").first()).toBeVisible();
            expect(
              await page
                .getByTestId("agenda-lista-appt")
                .evaluateAll((cartoes) =>
                  cartoes
                    .filter(
                      (c) =>
                        c.scrollHeight > c.clientHeight + 1 || c.scrollWidth > c.clientWidth + 1,
                    )
                    .map((c) => c.textContent ?? ""),
                ),
              "cartão da lista que corta o conteúdo",
            ).toEqual([]);
            await conferirAxe(page, `agenda lista ${l.nome} ${tema}`);
            await abrirAbaDaAgenda(page, "Dia");
            await profissionalComCartao(page, "agenda-appt");
          }
          // nenhum cartão do dia corta o que mostra (30 min cortava situação e valor)
          if (tela.caminho === "/admin/agenda") {
            // sem cartão na tela a conferência passaria vazia
            await expect(page.getByTestId("agenda-appt").first()).toBeVisible();
            expect(
              await page.getByTestId("agenda-appt").evaluateAll((cartoes) =>
                cartoes.flatMap((cartao) => {
                  const limite = cartao.getBoundingClientRect().bottom;
                  return [...cartao.children]
                    .filter((linha) => !linha.classList.contains("sr-only"))
                    .filter((linha) => linha.getBoundingClientRect().bottom > limite + 0.5)
                    .map((linha) => linha.textContent ?? "");
                }),
              ),
              "linha cortada no cartão",
            ).toEqual([]);
          }
          await conferirAxe(page, `${tela.caminho} ${l.nome} ${tema}`);
          if (tela.caminho === "/admin/agenda") {
            // a semana tem outra escala: nenhuma linha passa da borda do cartão
            await abrirAbaDaAgenda(page, "Semana");
            if (l.celular) {
              // no celular a Semana é a lista agrupada por dia
              await expect(page.getByTestId("agenda-lista-appt").first()).toBeVisible({
                timeout: 30_000,
              });
              await conferirAxe(page, `agenda semana ${l.nome} ${tema}`);
              return;
            }
            const cartoes = page.getByTestId("agenda-semana-appt");
            await expect(cartoes.first()).toBeVisible({ timeout: 30_000 });
            expect(
              await cartoes.evaluateAll((todos) =>
                todos.flatMap((cartao) => {
                  const limite = cartao.getBoundingClientRect().bottom;
                  return [...cartao.children]
                    .filter((linha) => linha.getBoundingClientRect().bottom > limite + 0.5)
                    .map((linha) => linha.textContent ?? "");
                }),
              ),
              "linha cortada no cartão da semana",
            ).toEqual([]);
            await conferirAxe(page, `agenda semana ${l.nome} ${tema}`);
          }
        } finally {
          await ctx.close();
        }
      });
    }

// Início do painel: o campo do link tem nome (axe "label") e nem o menu nem a saúde do
// sistema cortam texto
for (const l of LARGURAS)
  for (const tema of TEMAS) {
    test(`axe e textos inteiros: /admin, ${l.nome}, ${tema}`, async ({ browser, sessaoDaDona }) => {
      const ctx = await abrirContexto(browser, l, tema, { storageState: sessaoDaDona });
      const page = await ctx.newPage();
      try {
        await carregarTela(page, "/admin", /O que vamos resolver hoje/, tema);
        await expect(page.getByText(/profissionais conectados/)).toBeVisible({ timeout: 30_000 });
        await conferirAxe(page, `/admin ${l.nome} ${tema}`);
        if (l.celular) await page.getByRole("button", { name: "Abrir menu de navegação" }).click();
        await page.getByRole("button", { name: "Financeiro", exact: true }).click();
        const item = page.getByRole("link", { name: "Recebimentos dos Clientes" });
        await expect(item).toBeVisible();
        for (const texto of [
          item.locator("span"),
          page.getByText("Nenhuma instância configurada"),
          page.getByText(/profissionais conectados/),
        ])
          expect(
            await texto.evaluate(
              (el) =>
                el.scrollWidth <= el.clientWidth + 1 && el.scrollHeight <= el.clientHeight + 1,
            ),
            "texto cortado",
          ).toBe(true);
        if (l.celular) expect((await item.boundingBox())!.height).toBeGreaterThanOrEqual(44);
      } finally {
        await ctx.close();
      }
    });
  }

// o botão de suporte (WhatsApp) não existe nos painéis internos: nem em nenhuma tela da dona,
// nem na área do profissional (a plataforma tem o seu teste em axe-plataforma.spec.ts)
for (const tela of PAINEL)
  test(`painel: sem botão de suporte em ${tela.caminho}`, async ({ browser, sessaoDaDona }) => {
    const ctx = await abrirContexto(browser, LARGURAS[0], "light", { storageState: sessaoDaDona });
    const page = await ctx.newPage();
    try {
      await carregarTela(page, tela.caminho, tela.titulo, "light");
      await esperarSemBotao(page);
    } finally {
      await ctx.close();
    }
  });

test("área do profissional: sem botão de suporte", async ({ browser, sessaoDaDona }) => {
  const ctx = await abrirContexto(browser, LARGURAS[0], "light", { storageState: sessaoDaDona });
  const page = await ctx.newPage();
  try {
    await page.goto("/professional");
    await expect(page.getByRole("link", { name: "Comissões" })).toBeVisible({ timeout: 30_000 });
    await esperarSemBotao(page);
  } finally {
    await ctx.close();
  }
});

// WCAG 2.1.1 e 2.4.3: o diálogo abre pelo teclado, prende o foco e o devolve ao
// botão que o abriu; aberto, passa pelo mesmo axe
for (const tema of TEMAS) {
  test(`teclado e axe: novo agendamento na Agenda, ${tema}`, async ({ browser, sessaoDaDona }) => {
    const ctx = await abrirContexto(browser, LARGURAS[1], tema, { storageState: sessaoDaDona });
    const page = await ctx.newPage();
    try {
      await carregarTela(page, "/admin/agenda", /^Agenda$/, tema);
      // dia futuro: o "Novo" abre o diálogo a qualquer hora em que o teste rode
      await page.getByLabel("Data").fill(requireE2EEnv("E2E_DIA"));
      const abrir = page.getByRole("button", { name: "Novo", exact: true });
      await abrir.focus();
      await page.keyboard.press("Enter");
      const dialogo = page.getByRole("dialog", { name: "Novo agendamento" });
      await expect(dialogo).toBeVisible();
      // uma volta inteira de Tab sem sair do diálogo
      for (let i = 0; i < 25; i += 1) {
        await page.keyboard.press("Tab");
        // contains() vale também quando o foco está no próprio diálogo
        expect(await dialogo.evaluate((el) => el.contains(document.activeElement))).toBe(true);
      }
      await conferirAxe(page, `agenda novo agendamento ${tema}`);
      await page.keyboard.press("Escape");
      await expect(dialogo).toHaveCount(0);
      await expect(abrir).toBeFocused();
    } finally {
      await ctx.close();
    }
  });
}

// Foco devolvido nos três componentes de base, no navegador (o jsdom só prova o
// auxiliar; aqui vale o Radix de verdade, com a tela real):
//   Dialog (acima), AlertDialog sem gatilho (exclusão de registro) e Sheet (menu no celular)
test("foco devolvido: exclusão de registro (AlertDialog sem gatilho)", async ({
  browser,
  sessaoDaDona,
}) => {
  const ctx = await abrirContexto(browser, LARGURAS[1], "light", { storageState: sessaoDaDona });
  const page = await ctx.newPage();
  const nome = `Equipamento de teste ${Date.now().toString(36)}`;
  try {
    await carregarTela(page, "/admin/equipamentos", /^Equipamentos$/, "light");
    // cria um registro para ter o que excluir (a semente do banco descartável não tem)
    await page.getByRole("button", { name: "Novo", exact: true }).click();
    const formulario = page.getByRole("dialog");
    await expect(formulario).toBeVisible();
    await formulario.getByRole("textbox").first().fill(nome);
    await formulario.getByRole("button", { name: "Salvar", exact: true }).click();
    await expect(formulario).toHaveCount(0);
    const linha = page.getByRole("row", { name: new RegExp(nome) });
    await expect(linha).toBeVisible({ timeout: 30_000 });

    const excluir = linha.getByRole("button", { name: "Excluir registro" });
    await excluir.focus();
    await page.keyboard.press("Enter");
    const alerta = page.getByRole("alertdialog", { name: "Excluir item?" });
    await expect(alerta).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(alerta).toHaveCount(0);
    await expect(excluir).toBeFocused();

    // sem deixar sobra: exclui de verdade
    await page.keyboard.press("Enter");
    await alerta.getByRole("button", { name: "Excluir", exact: true }).click();
    await expect(linha).toHaveCount(0, { timeout: 30_000 });
  } finally {
    await ctx.close();
  }
});

test("foco devolvido: menu de navegação no celular (Sheet)", async ({ browser, sessaoDaDona }) => {
  const ctx = await abrirContexto(browser, LARGURAS[0], "light", { storageState: sessaoDaDona });
  const page = await ctx.newPage();
  try {
    await carregarTela(page, "/admin/clientes", /^Clientes$/, "light");
    const abrir = page.getByRole("button", { name: "Abrir menu de navegação" });
    await abrir.focus();
    await page.keyboard.press("Enter");
    const menu = page.getByRole("dialog");
    await expect(menu).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(menu).toHaveCount(0);
    await expect(abrir).toBeFocused();
  } finally {
    await ctx.close();
  }
});

// WCAG 2.4.1: o primeiro Tab oferece pular o menu; na Agenda há ainda o atalho
// para os cartões do dia. Os dois só aparecem com o foco, e passam pelo axe assim
for (const tema of TEMAS) {
  test(`atalhos de teclado e axe: painel e Agenda, ${tema}`, async ({ browser, sessaoDaDona }) => {
    const ctx = await abrirContexto(browser, LARGURAS[1], tema, { storageState: sessaoDaDona });
    const page = await ctx.newPage();
    try {
      await carregarTela(page, "/admin/agenda", /^Agenda$/, tema);
      const pular = page.getByRole("link", { name: "Pular para o conteúdo" });
      await page.locator("body").press("Tab");
      await expect(pular).toBeFocused();
      await expect(pular).toBeInViewport();
      await conferirAxe(page, `atalho de pular ${tema}`);
      await page.keyboard.press("Enter");
      await expect(page.getByRole("main")).toBeFocused();

      await page.getByLabel("Data").fill(requireE2EEnv("E2E_DIA"));
      const cartao = page.getByText("Cliente do horário ocupado").first();
      await expect(cartao).toBeVisible({ timeout: 30_000 });
      const atalho = page.getByRole("button", { name: "Ir para os agendamentos do dia" });
      // o atalho aparece por cima da grade: o cartão não sai do lugar (nada de salto)
      const primeiro = page.locator("button[data-status]").first();
      const altura = () =>
        primeiro.evaluate((el) => el.getBoundingClientRect().top + window.scrollY);
      const semAtalho = await altura();
      await atalho.focus();
      await expect(atalho).toBeInViewport();
      await expect(atalho).toHaveCSS("position", "absolute");
      expect(await altura()).toBe(semAtalho);
      await conferirAxe(page, `atalho da grade ${tema}`);
      await page.keyboard.press("Enter");
      await expect(page.locator("button[data-status]").first()).toBeFocused();
    } finally {
      await ctx.close();
    }
  });

  test(`atalho de pular e axe: área do profissional, ${tema}`, async ({
    browser,
    sessaoDaDona,
  }) => {
    const ctx = await abrirContexto(browser, LARGURAS[1], tema, { storageState: sessaoDaDona });
    const page = await ctx.newPage();
    try {
      await page.goto("/professional");
      await expect(page.getByRole("link", { name: "Comissões" })).toBeVisible({ timeout: 30_000 });
      const pular = page.getByRole("link", { name: "Pular para o conteúdo" });
      await page.locator("body").press("Tab");
      await expect(pular).toBeFocused();
      await expect(pular).toBeInViewport();
      await conferirAxe(page, `atalho de pular no profissional ${tema}`);
      await page.keyboard.press("Enter");
      await expect(page.getByRole("main")).toBeFocused();
    } finally {
      await ctx.close();
    }
  });

  test(`atalho de pular e axe: app do cliente, ${tema}`, async ({ browser }) => {
    const ctx = await abrirContexto(browser, LARGURAS[0], tema);
    const page = await ctx.newPage();
    try {
      await entrar(
        page,
        requireE2EEnv("E2E_CLIENTE_EMAIL"),
        requireE2EEnv("E2E_CLIENTE_SENHA"),
        /minha conta/i,
      );
      await page.goto("/app");
      await expect(page.getByRole("link", { name: "Minha conta" })).toBeVisible({
        timeout: 30_000,
      });
      const pular = page.getByRole("link", { name: "Pular para o conteúdo" });
      await page.locator("body").press("Tab");
      await expect(pular).toBeFocused();
      await expect(pular).toBeInViewport();
      await conferirAxe(page, `atalho de pular no app ${tema}`);
      await page.keyboard.press("Enter");
      await expect(page.getByRole("main")).toBeFocused();
    } finally {
      await ctx.close();
    }
  });
}

// A5: agendar num horário ocupado mostra os horários livres mais perto, dentro do diálogo; tocar num deles só
// troca o campo de horário (o foco volta ao campo) e nada é gravado: o banco recusou o pedido ocupado e a
// pessoa ainda toca em Salvar. A fixture não muda (a recusa não grava nada).
test("horário ocupado: sugere livres perto, tocar troca o horário e o axe passa, desktop 1280", async ({
  browser,
  sessaoDaDona,
}) => {
  const ctx = await abrirContexto(browser, LARGURAS[1], "light", { storageState: sessaoDaDona });
  const page = await ctx.newPage();
  try {
    await carregarTela(page, "/admin/agenda", /^Agenda$/, "light");
    await page.getByLabel("Data").fill(requireE2EEnv("E2E_DIA"));
    await expect(page.getByText("Cliente do horário ocupado").first()).toBeVisible({
      timeout: 30_000,
    });
    await page.getByRole("button", { name: "Novo", exact: true }).click();
    const dialogo = page.getByRole("dialog", { name: "Novo agendamento" });
    await expect(dialogo).toBeVisible();
    const campoDoHorario = dialogo.locator('input[type="time"]');
    const ocupado = requireE2EEnv("E2E_HORA_OCUPADA");
    await campoDoHorario.fill(ocupado);
    await dialogo.getByRole("combobox").nth(0).click();
    await page.getByRole("option", { name: "Cliente do horário ocupado" }).click();
    await dialogo.getByRole("combobox").nth(1).click();
    await page.getByRole("option", { name: SERVICO }).click();
    await dialogo.getByRole("button", { name: "Salvar", exact: true }).click();

    const sugestoes = dialogo.getByTestId("sugestoes-de-horario");
    await expect(sugestoes).toBeVisible({ timeout: 30_000 });
    await expect(sugestoes).toContainText("Esse horário está ocupado");
    const botoes = sugestoes.getByRole("button");
    await expect(botoes.first()).toBeVisible({ timeout: 30_000 });
    expect(await botoes.count(), "no máximo 4 sugestões").toBeLessThanOrEqual(4);
    const escolhido = (await botoes.first().textContent())!.trim();
    expect(escolhido, "a sugestão não é o horário ocupado").not.toBe(ocupado);
    await conferirAxe(page, "novo agendamento com sugestões de horário");

    await botoes.first().click();
    await expect(campoDoHorario).toHaveValue(escolhido);
    await expect(campoDoHorario).toBeFocused();
    await expect(sugestoes).toHaveCount(0);
    // continua o mesmo diálogo, com o cliente e o serviço escolhidos: nada foi gravado pelo toque
    await expect(dialogo).toBeVisible();
  } finally {
    await ctx.close();
  }
});

// A4-4: o detalhe do atendimento sobe como folha inferior no celular. Aberta, ela passa no axe, fica
// colada embaixo com a área segura no preenchimento, tem alvos de 44 px e, ao fechar com Esc, o foco volta
// ao cartão que a abriu (WCAG 2.4.3).
for (const tema of TEMAS)
  test(`folha do atendimento: axe, alvos, área segura e foco de volta, celular 390, ${tema}`, async ({
    browser,
    sessaoDaDona,
  }) => {
    const l = LARGURAS[0];
    const ctx = await abrirContexto(browser, l, tema, { storageState: sessaoDaDona });
    const page = await ctx.newPage();
    try {
      await carregarTela(page, "/admin/agenda", /^Agenda$/, tema);
      await page.getByLabel("Data").fill(requireE2EEnv("E2E_DIA"));
      await expect(page.getByRole("tab", { name: "Lista", exact: true })).toHaveAttribute(
        "aria-selected",
        "true",
        { timeout: 30_000 },
      );
      const cartao = page.getByTestId("agenda-lista-appt").first();
      await expect(cartao).toBeVisible({ timeout: 30_000 });
      await cartao.focus();
      await cartao.click();
      const folha = page.getByRole("dialog", { name: "Detalhes do atendimento" });
      await expect(folha).toBeVisible();
      // a animação de entrada termina antes de medir
      await expect
        .poll(async () => {
          const caixa = await folha.boundingBox();
          return caixa ? Math.round(caixa.y + caixa.height) : -1;
        })
        .toBe(l.height);
      // colada embaixo, com o preenchimento de 1,5 rem (24 px) mais a área segura do aparelho
      const baixo = await folha.evaluate((e) => parseFloat(getComputedStyle(e).paddingBottom));
      expect(baixo, "preenchimento de baixo da folha").toBeGreaterThanOrEqual(24);
      // e o preenchimento usa a área segura do aparelho: o Playwright não simula o inset, então confere
      // que a regra de CSS que vale para a folha leva env(safe-area-inset-bottom)
      const usaAreaSegura = await folha.evaluate((el) => {
        // desce pelas camadas (@layer) e consultas (@media) até as regras de estilo
        const regrasDe = (lista: CSSRuleList): CSSStyleRule[] =>
          [...lista].flatMap((r) =>
            r instanceof CSSStyleRule
              ? [r]
              : "cssRules" in r
                ? regrasDe((r as CSSGroupingRule).cssRules)
                : [],
          );
        return [...document.styleSheets].some((folhaDeEstilo) => {
          try {
            return regrasDe(folhaDeEstilo.cssRules).some(
              (regra) =>
                el.matches(regra.selectorText) && regra.cssText.includes("safe-area-inset-bottom"),
            );
          } catch {
            return false; // folha de outra origem
          }
        });
      });
      expect(usaAreaSegura, "regra de CSS da folha com env(safe-area-inset-bottom)").toBe(true);
      await conferirAxe(page, `folha do atendimento ${l.nome} ${tema}`);
      const pequenos = await folha
        .locator("button, a, input, select, textarea, [role=button]")
        .evaluateAll((els) =>
          els
            .filter((e) => (e as HTMLElement).offsetParent !== null)
            .map((e) => {
              const r = e.getBoundingClientRect();
              return {
                nome: e.getAttribute("aria-label") ?? e.textContent ?? "",
                w: r.width,
                h: r.height,
              };
            })
            .filter((x) => x.w < 43.5 || x.h < 43.5),
        );
      expect(pequenos, "controles da folha com menos de 44 px").toEqual([]);
      await page.keyboard.press("Escape");
      await expect(folha).toBeHidden();
      await expect(cartao).toBeFocused();
    } finally {
      await ctx.close();
    }
  });

// WCAG 2.4.3: confirmar recarrega a agenda e o botão usado deixa de existir; o foco vai
// para o cartão do mesmo atendimento, nunca para o topo da página. Usa reservas da semente
test("foco depois de Confirmar: quadro Por situação e detalhe do Dia", async ({
  browser,
  sessaoDaDona,
}) => {
  const ctx = await abrirContexto(browser, LARGURAS[1], "light", { storageState: sessaoDaDona });
  const page = await ctx.newPage();
  try {
    await carregarTela(page, "/admin/agenda", /^Agenda$/, "light");
    await page.getByLabel("Data").fill(requireE2EEnv("E2E_DIA"));

    await page.getByRole("tab", { name: "Por situação" }).click();
    const confirmar = page
      .getByRole("button", { name: /^Confirmar agendamento de .+ às \d{2}:\d{2}$/ })
      .first();
    await expect(confirmar).toBeVisible({ timeout: 30_000 });
    const id = await confirmar
      .locator("xpath=ancestor::*[@data-atendimento][1]")
      .getAttribute("data-atendimento");
    const cliente = (await confirmar.getAttribute("aria-label"))!
      .replace(/^Confirmar agendamento de /, "")
      .replace(/ às \d{2}:\d{2}$/, "");
    await confirmar.focus();
    await page.keyboard.press("Enter");
    await expect(
      page.getByText(`Agendamento de ${cliente} confirmado`, { exact: true }).first(),
    ).toBeVisible({ timeout: 30_000 });
    const cartao = page.locator(`[data-atendimento="${id}"]`);
    await expect(cartao).toHaveAccessibleName(/, Confirmado$/, { timeout: 30_000 });
    await expect(cartao).toBeFocused();

    await page.getByRole("tab", { name: "Dia" }).click();
    const pendente = page.locator('button[data-status="pending"]').first();
    await expect(pendente).toBeVisible({ timeout: 30_000 });
    const idNoDia = await pendente.getAttribute("data-atendimento");
    await pendente.focus();
    await page.keyboard.press("Enter");
    const detalhe = page.getByRole("dialog", { name: "Detalhes do atendimento" });
    await detalhe.getByRole("button", { name: /^Confirmar/ }).press("Enter");
    await expect(detalhe).toHaveCount(0, { timeout: 30_000 });
    const noDia = page.locator(`button[data-atendimento="${idNoDia}"]`);
    await expect(noDia).toHaveAttribute("data-status", "confirmed", { timeout: 30_000 });
    await expect(noDia).toBeFocused();
  } finally {
    await ctx.close();
  }
});
