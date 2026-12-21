/**
 * Dimensão 6 (acessibilidade), fatia 2: os ESTADOS ABERTOS que o axe de página não vê. O axe só
 * varre o estado inicial de cada tela; diálogo, alerta e gaveta abertos nunca passavam por ele.
 * Aqui cada um abre PELO TECLADO, é percorrido só com Tab (o foco fica dentro, cada parada tem
 * nome acessível e foco visível de 3:1 e 2 px, medidos de verdade: support/teclado.ts), passa
 * pelo axe WCAG 2.2 AA aberto e, com Esc, fecha devolvendo o foco ao gatilho.
 *
 *   E1  cadastro "Novo" (diálogo com formulário), no painel da dona: 390 e 1280, claro e escuro;
 *   E2  exclusão de registro (AlertDialog sem gatilho), 390 e 1280, claro e escuro;
 *   E3  menu de navegação no celular (gaveta), 390, claro e escuro.
 *
 * Roda no grupo 3 de scripts/e2e/agendamento-banco-local.sh (a dona de teste e a semente do banco
 * descartável). O registro de E2 é criado e excluído pelo próprio teste.
 */
import { abrirContexto, carregarTela, conferirAxe, LARGURAS, TEMAS } from "./support/axe";
import { expect, test } from "./support/equipe-de-teste";
import { abrirPeloTeclado, fecharComEscDevolveFoco, passeioDoDialogo } from "./support/teclado";

test.describe.configure({ timeout: 180_000 });

for (const tema of TEMAS) {
  for (const l of LARGURAS) {
    test(`estado aberto: cadastro Novo em Equipamentos, ${l.nome}, ${tema}`, async ({
      browser,
      sessaoDaDona,
    }) => {
      const ctx = await abrirContexto(browser, l, tema, { storageState: sessaoDaDona });
      const page = await ctx.newPage();
      try {
        await carregarTela(page, "/admin/equipamentos", /^Equipamentos$/, tema);
        const novo = page.getByRole("button", { name: "Novo", exact: true });
        const dialogo = page.getByRole("dialog");
        await abrirPeloTeclado(page, novo, dialogo);
        await passeioDoDialogo(page, dialogo, `cadastro Novo ${l.nome} ${tema}`);
        await conferirAxe(page, `equipamentos cadastro aberto ${l.nome} ${tema}`);
        await fecharComEscDevolveFoco(page, dialogo, novo);
      } finally {
        await ctx.close();
      }
    });

    test(`estado aberto: exclusão de registro em Equipamentos, ${l.nome}, ${tema}`, async ({
      browser,
      sessaoDaDona,
    }) => {
      const ctx = await abrirContexto(browser, l, tema, { storageState: sessaoDaDona });
      const page = await ctx.newPage();
      const nome = `Equipamento axe ${Date.now().toString(36)}`;
      let criado = false;
      try {
        await carregarTela(page, "/admin/equipamentos", /^Equipamentos$/, tema);
        // cria um registro para ter o que excluir (o registro desta execução, com nome único)
        await page.getByRole("button", { name: "Novo", exact: true }).click();
        const formulario = page.getByRole("dialog");
        await expect(formulario).toBeVisible();
        await formulario.getByRole("textbox").first().fill(nome);
        await formulario.getByRole("button", { name: "Salvar", exact: true }).click();
        await expect(formulario).toHaveCount(0);
        const linha = page.getByRole("row", { name: new RegExp(nome) });
        await expect(linha).toBeVisible({ timeout: 30_000 });
        criado = true;

        const excluir = linha.getByRole("button", { name: "Excluir registro" });
        const alerta = page.getByRole("alertdialog", { name: "Excluir item?" });
        await abrirPeloTeclado(page, excluir, alerta);
        await passeioDoDialogo(page, alerta, `exclusão ${l.nome} ${tema}`);
        await conferirAxe(page, `equipamentos exclusao aberta ${l.nome} ${tema}`);
        await fecharComEscDevolveFoco(page, alerta, excluir);

        // sem deixar sobra: exclui de verdade
        await page.keyboard.press("Enter");
        await expect(alerta).toBeVisible();
        await alerta.getByRole("button", { name: "Excluir", exact: true }).click();
        await expect(linha).toHaveCount(0, { timeout: 30_000 });
        criado = false;
      } finally {
        // falha no meio (inclusive um defeito de acessibilidade achado de verdade) não deixa o
        // registro no banco: tela nova, exclui a linha desta execução; o erro original segue
        if (criado) {
          try {
            await page.goto("/admin/equipamentos");
            const sobra = page.getByRole("row", { name: new RegExp(nome) });
            await sobra.getByRole("button", { name: "Excluir registro" }).click();
            await page
              .getByRole("alertdialog", { name: "Excluir item?" })
              .getByRole("button", { name: "Excluir", exact: true })
              .click();
            await expect(sobra).toHaveCount(0, { timeout: 30_000 });
          } catch {
            // a limpeza não mascara a falha do teste
          }
        }
        await ctx.close();
      }
    });
  }

  test(`estado aberto: menu de navegação no celular (gaveta), ${tema}`, async ({
    browser,
    sessaoDaDona,
  }) => {
    const celular = LARGURAS[0];
    const ctx = await abrirContexto(browser, celular, tema, { storageState: sessaoDaDona });
    const page = await ctx.newPage();
    try {
      await carregarTela(page, "/admin/clientes", /^Clientes$/, tema);
      const abrir = page.getByRole("button", { name: "Abrir menu de navegação" });
      const menu = page.getByRole("dialog");
      await abrirPeloTeclado(page, abrir, menu);
      await passeioDoDialogo(page, menu, `menu no celular ${tema}`);
      await conferirAxe(page, `clientes menu aberto celular ${tema}`);
      await fecharComEscDevolveFoco(page, menu, abrir);
    } finally {
      await ctx.close();
    }
  });
}
