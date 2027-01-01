import { appendFileSync } from "node:fs";
import { expect, test, type Locator, type Page } from "@playwright/test";

import {
  abrirContexto,
  carregarTela,
  LARGURAS,
  TEMAS,
  type Largura,
  type Tema,
} from "./support/axe";
import { capturar, CHROMIUM_EM_PORTUGUES } from "./support/capturas";
import { sessaoAoAbrir } from "./support/equipe-de-teste";
import { assertMutableE2ETarget, requireE2EEnv } from "./support/safety";

/**
 * Capturas para a homologação (item 15: fatia 15a, Agenda e Início; fatia 15b,
 * Clientes, Configurações, Integrações, Sofia "Em breve", a página pública da
 * loja e o /agendar), em 390 e 1280 nos dois temas, com a dona da fixture
 * sintética (tests/e2e/fixtures/homologacao-capturas.sql); as telas públicas
 * num contexto sem sessão, como o cliente as vê. Cada captura:
 *   - espera a tela pronta (carregarTela: título, tema, nada carregando, sem
 *     animação) e confere o tema pedido e que não há rolagem horizontal;
 *   - grava a PNG e o TEXTO VISÍVEL da tela ao lado (o executor recusa token,
 *     chave ou endereço interno nesse texto: o artefato do CI é público);
 *   - acrescenta uma linha a registro.jsonl (o executor monta o índice e o
 *     manifest a partir dele).
 * Nada é gravado no banco: o aviso de fora do expediente sai pelo "Voltar" e o
 * /agendar para em "Seus dados", sem finalizar.
 * Executor: scripts/e2e/homologacao-capturas-banco-local.sh.
 */

const LOJA_ID = "e5c00000-0000-4000-8000-0000000000a0";
const TOKEN = process.env.E2E_HOMOLOG_TOKEN ?? "";
// a loja desta execução: o token fica no slug (e no source_url, a marca de dono que
// a remoção confere), nunca no nome, que é o que a homologação vê
const SLUG = `e2e-homologacao-capturas-${TOKEN}`;

// 18 estados por variação (painel e páginas públicas)
test.describe.configure({ mode: "serial", timeout: 480_000 });
// campos de data e hora em dd/mm/aaaa e 24 h, como o usuário vê (PH-16)
test.use(CHROMIUM_EM_PORTUGUES);
// nenhuma ação espera sem fim: um elemento que não aparece reprova em 1 min apontando
// o localizador, em vez de consumir o teto da variação (o padrão do Playwright é 0)
test.use({ actionTimeout: 60_000 });

/**
 * A Agenda na aba pedida, montada: no Dia, a coluna do profissional da fixture;
 * nas outras (no celular a Semana é uma lista por dia e a aba Lista é a tela
 * nova; o Mês, a contagem por dia), a aba selecionada e o painel dela com os
 * atendimentos da fixture. No celular o Dia mostra UMA coluna, a do seletor de
 * profissional: a captura escolhe o profissional da fixture nele.
 */
async function agendaNaAba(page: Page, tema: Tema, aba: string) {
  await carregarTela(page, "/admin/agenda", /^Agenda$/, tema);
  const guia = page.getByRole("tab", { name: aba, exact: true });
  await guia.click();
  await expect(guia).toHaveAttribute("aria-selected", "true");
  if (aba === "Dia" && (page.viewportSize()?.width ?? Infinity) <= 767) {
    // o seletor só existe no celular (campo nativo "Profissional")
    await page
      .getByRole("combobox", { name: "Profissional", exact: true })
      .selectOption({ label: "Rafael Exemplo" });
  }
  if (aba === "Dia") {
    await expect(colunaDoRafael(page)).toBeVisible({ timeout: 30_000 });
  } else {
    // o mês usa sr-only "N agendamentos" (WCAG 2.5.3); a semana mostra "N agend." — ambos casam
    await expect(page.getByRole("tabpanel").first()).toContainText(/Exemplo|[1-9]\d* agend/, {
      timeout: 30_000,
    });
  }
  await page.waitForLoadState("networkidle", { timeout: 10_000 }).catch(() => {});
  await expect(page.locator(".animate-spin, .animate-pulse")).toHaveCount(0, { timeout: 30_000 });
}

/**
 * O nome do profissional da fixture na grade do Dia. No celular o seletor de
 * profissional (campo nativo) também traz o nome numa <option> escondida: ela
 * não conta como "a coluna na tela".
 */
function colunaDoRafael(page: Page): Locator {
  return page.getByText("Rafael Exemplo").and(page.locator(":not(option)")).first();
}

/** Amanhã no fuso da loja, "AAAA-MM-DD" (dia aberto na fixture). */
function amanhaNaLoja(): string {
  const hoje = new Date().toLocaleDateString("en-CA", { timeZone: "America/Sao_Paulo" });
  const d = new Date(`${hoje}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().slice(0, 10);
}

/**
 * O diálogo "Novo agendamento" aberto pelo botão do topo, AMANHÃ (hoje, um
 * horário que já passou tem outra recusa), já preenchido.
 */
async function novoAgendamento(page: Page, tema: Tema, hora: string) {
  await agendaNaAba(page, tema, "Dia");
  await page.getByLabel("Data").fill(amanhaNaLoja());
  await expect(colunaDoRafael(page)).toBeVisible({ timeout: 30_000 });
  await page.getByRole("button", { name: "Novo", exact: true }).click();
  const dialogo = page.getByRole("dialog", { name: "Novo agendamento" });
  await expect(dialogo).toBeVisible();
  // pelo botão do topo o diálogo pede o profissional, o cliente (lista com busca)
  // e o serviço: cada campo pelo nome, com limite curto (nada de esperar à toa)
  const curto = { timeout: 15_000 };
  await dialogo.locator('input[type="time"]').fill(hora, curto);
  await dialogo.getByRole("combobox", { name: /Profissional/ }).click(curto);
  await page.getByRole("option", { name: "Rafael Exemplo" }).click(curto);
  await dialogo.getByRole("option", { name: /Ana Exemplo/ }).click(curto);
  await dialogo.getByRole("combobox", { name: /Serviço/ }).click(curto);
  await page.getByRole("option", { name: /Corte Exemplo/ }).click(curto);
  return dialogo;
}

/** O botão da data do /agendar para o dia do mês pedido (texto "sábado19dez"). */
function botaoDaData(page: Page, dia: number) {
  return page
    .getByRole("main")
    .getByRole("button")
    .filter({ hasText: new RegExp(`^[^\\d]+0?${dia}[^\\d]`) })
    .first();
}

/** O /agendar da loja, como o cliente, até "Seus dados" (sem finalizar). */
async function capturarAgendar(page: Page, l: Largura, tema: Tema) {
  await carregarTela(page, `/agendar/${SLUG}`, /^Escolha o serviço$/, tema);
  await capturar(page, l, tema, "agendar", "servico");
  await page.getByRole("button", { name: /Corte Exemplo/ }).click();
  await expect(page.getByRole("heading", { name: "Escolha o profissional" })).toBeVisible();
  await capturar(page, l, tema, "agendar", "profissional");
  await page.getByRole("button", { name: /Rafael Exemplo/ }).click();
  await expect(page.getByRole("heading", { name: "Escolha a data" })).toBeVisible();
  // amanhã (dia aberto, com um confirmado às 10:00: o horário aparece ocupado)
  const data = botaoDaData(page, Number(amanhaNaLoja().slice(8, 10)));
  await data.click();
  await expect(page.getByRole("heading", { name: "Escolha o horário" })).toBeVisible();
  await expect(page.getByRole("button", { name: "08:00" })).toBeVisible({ timeout: 30_000 });
  // a faixa de datas rola na horizontal: o dia escolhido fica à vista na captura
  await data.evaluate((el) => el.scrollIntoView({ block: "nearest", inline: "center" }));
  await capturar(page, l, tema, "agendar", "horarios");
  await page.getByRole("button", { name: "08:00" }).click();
  await expect(page.getByRole("heading", { name: "Seus dados" })).toBeVisible();
  await capturar(page, l, tema, "agendar", "seus-dados");
}

for (const tema of TEMAS)
  for (const l of LARGURAS)
    test(`capturas da homologação: painel e páginas públicas, ${l.nome}, ${tema}`, async ({
      browser,
    }) => {
      assertMutableE2ETarget("capturas da homologação");
      requireE2EEnv("E2E_HOMOLOG_TOKEN");
      const ctx = await abrirContexto(browser, l, tema);
      try {
        await sessaoAoAbrir(
          ctx,
          "e2e-homolog-dona@exemplo.test",
          requireE2EEnv("E2E_HOMOLOG_SENHA"),
          `admin:owner:${LOJA_ID}`,
        );
        const page = await ctx.newPage();

        // o app lê ESTE banco, provado de dois jeitos, sem o token na tela:
        // (1) a sessão acima saiu do login com a senha sorteada pela fixture DESTA
        // execução (só existe no banco semeado agora), e vai ao localStorage com a
        // chave da URL do E2E_SUPABASE_URL: o /admin só abre logado (o título abaixo)
        // se o app usar esse mesmo Supabase; (2) mais abaixo, a página pública abre
        // pelo slug com o token desta execução (o servidor do app lê a loja) e mostra
        // o h1 "Barbearia Exemplo"
        await carregarTela(page, "/admin", /O que vamos resolver hoje\?/, tema);

        // Início: os indicadores dos últimos 30 dias e a saúde do sistema
        await expect(page.getByRole("button", { name: "30 dias" })).toHaveAttribute(
          "aria-pressed",
          "true",
        );
        await capturar(page, l, tema, "inicio", "indicadores-30-dias");
        const saude = page
          .locator("div", { has: page.getByText("Saúde do sistema") })
          .filter({ has: page.getByText("WhatsApp", { exact: true }) })
          .last();
        await saude.scrollIntoViewIfNeeded();
        await capturar(page, l, tema, "inicio", "saude-do-sistema", saude);

        // Agenda: no celular a Lista do dia (a tela nova), depois Dia, Semana, Mês e
        // "Por situação"
        if (l.celular) {
          await agendaNaAba(page, tema, "Lista");
          await capturar(page, l, tema, "agenda", "lista");
        }
        await agendaNaAba(page, tema, "Dia");
        await capturar(page, l, tema, "agenda", "dia");
        await agendaNaAba(page, tema, "Semana");
        await capturar(page, l, tema, "agenda", "semana");
        await agendaNaAba(page, tema, "Mês");
        await capturar(page, l, tema, "agenda", "mes");
        await agendaNaAba(page, tema, "Por situação");
        await capturar(page, l, tema, "agenda", "por-situacao");

        // o diálogo "Novo agendamento" e o aviso de fora do expediente (sem gravar)
        const dialogo = await novoAgendamento(page, tema, "07:30");
        await capturar(page, l, tema, "agenda", "novo-agendamento", dialogo);
        await dialogo.getByRole("button", { name: "Salvar" }).click();
        const aviso = page.getByRole("alertdialog", { name: "Marcar mesmo assim?" });
        await expect(aviso).toBeVisible({ timeout: 30_000 });
        await expect(aviso).toContainText(/fora do expediente do estabelecimento/i);
        await capturar(page, l, tema, "agenda", "aviso-fora-do-expediente", aviso);
        await aviso.getByRole("button", { name: "Voltar" }).click();
        await expect(aviso).toBeHidden();
        await dialogo.getByRole("button", { name: "Cancelar" }).click();
        await expect(dialogo).toBeHidden();
        await expect(page.getByText("Agendamento criado")).toHaveCount(0);

        // Clientes: a lista com os clientes da fixture
        await carregarTela(page, "/admin/clientes", /^Clientes$/, tema);
        // no celular a lista vira cartões e a tabela fica oculta: vale o que está à vista
        await expect(page.getByText("Ana Exemplo").filter({ visible: true }).first()).toBeVisible({
          timeout: 30_000,
        });
        await capturar(page, l, tema, "clientes", "lista");

        // Configurações: Identidade (a aba que abre) e Horários; Integrações
        await carregarTela(page, "/admin/configuracoes", /^Configurações$/, tema);
        await capturar(page, l, tema, "configuracoes", "identidade");
        const horarios = page.getByRole("tab", { name: "Horários", exact: true });
        await horarios.click();
        await expect(horarios).toHaveAttribute("aria-selected", "true");
        await capturar(page, l, tema, "configuracoes", "horarios");
        await carregarTela(
          page,
          "/admin/configuracoes/integracoes",
          /^Central de Integrações$/,
          tema,
        );
        await capturar(page, l, tema, "configuracoes", "integracoes");

        // Sofia: com as telas internas fechadas no lançamento (I1), a tela "Em breve"
        // no lugar do Impacto (/admin/sofia leva à Central de Atendimento)
        await carregarTela(page, "/admin/sofia-impacto", /^Sofia no WhatsApp: em breve$/, tema);
        await capturar(page, l, tema, "sofia", "em-breve");
      } finally {
        await ctx.close();
      }

      // as páginas públicas, sem sessão, como o cliente as vê
      const publico = await abrirContexto(browser, l, tema);
      try {
        const page = await publico.newPage();
        // o slug traz o token desta execução (só hexadecimal, validado no executor);
        // o h1 é o nome limpo da loja
        await carregarTela(page, `/${SLUG}`, /^Barbearia Exemplo$/, tema);
        await expect(
          page.getByText("Rafael Exemplo").filter({ visible: true }).first(),
        ).toBeVisible();
        await capturar(page, l, tema, "publica", "perfil-da-loja");
        await capturarAgendar(page, l, tema);
      } finally {
        await publico.close();
      }
      appendFileSync(requireE2EEnv("E2E_HOMOLOG_MARCA"), `${l.width}-${tema}:${TOKEN}\n`);
    });
