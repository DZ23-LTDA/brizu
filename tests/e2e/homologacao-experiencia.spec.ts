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
import { criarPortaoDaDisponibilidade } from "./support/consulta-da-disponibilidade";
import { sessaoAoAbrir } from "./support/equipe-de-teste";
import { assertMutableE2ETarget, requireE2EEnv } from "./support/safety";

/**
 * D8 (experiência): as provas visuais em duas visões, sem login de pessoa real.
 * Cada tela nos estados VAZIO (a loja vazia da fixture tests/e2e/fixtures/
 * homologacao-experiencia.sql, com a dona dela) e COM DADO (a loja da 15a, com os
 * acréscimos da mesma fixture), em 390 e 1280 nos dois temas: Início, Agenda (Dia e
 * Semana), Atendimento (F11: lista, conversa e, no celular, a ficha numa coluna
 * só), o cabeçalho (F3: um só atalho de Conversas e a busca), Clientes (F24:
 * primeira página de 50, "Carregar mais" e a busca no servidor), Financeiro e o
 * /agendar (F16: o dia em que o profissional não atende e o aviso do 409).
 *
 * Antes de capturar, cada estado confere o que o define (o texto do vazio, ou uma
 * linha da fixture) e que nenhuma imagem de fora do app está na tela (nenhuma foto
 * de pessoa real). A captura em si (tema, rolagem, PNG, texto visível e registro) é
 * a comum, tests/e2e/support/capturas.ts.
 *
 * No /agendar nada sai do navegador para gravar: o 409 é a resposta local da
 * confirmação (page.route), a contagem anônima de passos é respondida localmente,
 * o sendBeacon não envia, o service worker fica desligado e QUALQUER outra
 * requisição que não seja leitura conhecida é bloqueada e reprova o teste. O
 * executor ainda confere no banco que nenhum agendamento novo apareceu.
 * Executor: scripts/e2e/homologacao-capturas-banco-local.sh (depois do spec da 15a).
 */

const LOJA_15A = "e5c00000-0000-4000-8000-0000000000a0";
const LOJA_VAZIA = "e5d00000-0000-4000-8000-0000000000a0";
const TOKEN = process.env.E2E_HOMOLOG_TOKEN ?? "";

// 20 estados por variação (19 no computador: a ficha do cliente divide a tela com a conversa)
// (teto de 8 min por variação, como a 15a: 4 × 8 + 4 × 8 = 64 min cabem no passo de 70)
test.describe.configure({ mode: "serial", timeout: 480_000 });
// campos de data e hora em dd/mm/aaaa e 24 h, como o usuário vê (PH-16)
test.use(CHROMIUM_EM_PORTUGUES);
// nenhuma ação espera sem fim: um elemento que não aparece reprova em 1 min apontando
// o localizador, em vez de consumir o teto da variação (o padrão do Playwright é 0,
// sem limite; foi assim que a qa/ estourou os 8 min no seletor que não existia)
test.use({ actionTimeout: 60_000 });

/** Nenhuma imagem de fora do app à vista (fotos só sairiam de URL externa). */
async function semImagemDeFora(page: Page, rotulo: string) {
  const deFora = await page.evaluate(() =>
    Array.from(document.images)
      .filter((img) => img.getClientRects().length > 0)
      .map((img) => new URL(img.currentSrc || img.src, location.href))
      .filter((u) => u.origin !== location.origin && u.protocol !== "data:")
      .map((u) => u.origin),
  );
  expect(deFora, `${rotulo}: imagem de fora do app na tela`).toEqual([]);
}

/** A captura comum, depois de conferir que não há imagem de fora. */
async function capturarD8(
  page: Page,
  l: Largura,
  tema: Tema,
  tela: string,
  estado: string,
  alvo?: Locator,
) {
  await semImagemDeFora(page, `${tela}/${estado} ${l.nome} ${tema}`);
  await capturar(page, l, tema, tela, estado, alvo);
}

/** O que está à vista com este texto (no celular há versões escondidas da lista). */
function visivel(page: Page, texto: string | RegExp): Locator {
  return page.getByText(texto).filter({ visible: true }).first();
}

/** A Agenda carregada: rede quieta (com teto) e nenhum indicador de carga. */
async function agendaCarregada(page: Page) {
  await page.waitForLoadState("networkidle", { timeout: 10_000 }).catch(() => {});
  await expect(page.locator(".animate-spin, .animate-pulse")).toHaveCount(0, { timeout: 30_000 });
}

/**
 * A Agenda na aba pedida, montada; no celular o Dia mostra o profissional pedido. O
 * seletor de profissional só existe com dois ou mais (seletor-de-profissional.tsx):
 * com um só, o Dia já é o dele e não há o que escolher.
 */
async function abrirAba(page: Page, tema: Tema, aba: "Dia" | "Semana", profissional: string) {
  await carregarTela(page, "/admin/agenda", /^Agenda$/, tema);
  const guia = page.getByRole("tab", { name: aba, exact: true });
  await guia.click();
  await expect(guia).toHaveAttribute("aria-selected", "true");
  await agendaCarregada(page);
  if (aba === "Dia" && (page.viewportSize()?.width ?? Infinity) <= 767) {
    const seletor = page.getByRole("combobox", { name: "Profissional", exact: true });
    if ((await seletor.count()) > 0) {
      await seletor.selectOption({ label: profissional });
      await agendaCarregada(page);
    }
  }
}

/** O dia da loja daqui a `n` dias, "AAAA-MM-DD". */
function diaNaLoja(n: number): string {
  const hoje = new Date().toLocaleDateString("en-CA", { timeZone: "America/Sao_Paulo" });
  const d = new Date(`${hoje}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

/**
 * Quem o Rafael Exemplo atende hoje na loja da 15a: a Ana Exemplo no dia da fixture
 * (E2E_HOMOLOG_DIA_15A, lido no banco pelo executor) e a Gabi Exemplo no seguinte.
 */
function clienteDoRafaelHoje(): string {
  const diaDaFixture = requireE2EEnv("E2E_HOMOLOG_DIA_15A");
  const hoje = diaNaLoja(0);
  if (hoje === diaDaFixture) return "Ana Exemplo";
  const seguinte = new Date(`${diaDaFixture}T12:00:00Z`);
  seguinte.setUTCDate(seguinte.getUTCDate() + 1);
  if (hoje === seguinte.toISOString().slice(0, 10)) return "Gabi Exemplo";
  throw new Error(`hoje (${hoje}) não é o dia da fixture da 15a (${diaDaFixture}) nem o seguinte`);
}

/** O botão da data do /agendar para o dia do mês pedido (texto "sábado19dez"). */
function botaoDaData(page: Page, dia: number) {
  return page
    .getByRole("main")
    .getByRole("button")
    .filter({ hasText: new RegExp(`^[^\\d]+0?${dia}[^\\d]`) })
    .first();
}

/** O /agendar da loja da 15a até a etapa do horário, no dia pedido (AAAA-MM-DD). */
async function agendarAteOHorario(page: Page, tema: Tema, profissional: string, dia: string) {
  await carregarTela(
    page,
    `/agendar/e2e-homologacao-capturas-${TOKEN}`,
    /^Escolha o serviço$/,
    tema,
  );
  await page.getByRole("button", { name: /Corte Exemplo/ }).click();
  await expect(page.getByRole("heading", { name: "Escolha o profissional" })).toBeVisible();
  await page.getByRole("button", { name: new RegExp(profissional) }).click();
  await expect(page.getByRole("heading", { name: "Escolha a data" })).toBeVisible();
  const data = botaoDaData(page, Number(dia.slice(8, 10)));
  await data.click();
  await expect(page.getByRole("heading", { name: "Escolha o horário" })).toBeVisible();
  // a faixa de datas rola na horizontal: o dia escolhido fica à vista na captura
  await data.evaluate((el) => el.scrollIntoView({ block: "nearest", inline: "center" }));
}

/** Os endereços que o sendBeacon da página tentou (o do teste só anota, não envia). */
async function beaconsDa(page: Page): Promise<string[]> {
  return page.evaluate(
    () => (window as unknown as { __beaconsDoTeste?: string[] }).__beaconsDoTeste ?? [],
  );
}

/** As leituras que o /agendar faz por POST no Supabase (o resto do POST é gravação). */
const LEITURAS_POR_POST = [
  // brizu_fila_disponivel: no dia sem horário, só pergunta (boolean, STABLE) se a loja avisa de vaga
  /^\/rest\/v1\/rpc\/(dz23_shop_ready_for_booking|list_public_booking_professionals|brizu_fila_disponivel)$/,
];

for (const tema of TEMAS)
  for (const l of LARGURAS)
    test(`D8: telas vazias e com dado, ${l.nome}, ${tema}`, async ({ browser }) => {
      assertMutableE2ETarget("capturas da D8");
      requireE2EEnv("E2E_HOMOLOG_TOKEN");

      // 1. a loja VAZIA, com a dona dela: os estados vazios
      const vazia = await abrirContexto(browser, l, tema);
      try {
        await sessaoAoAbrir(
          vazia,
          "e2e-homolog-vazia@example.test",
          requireE2EEnv("E2E_HOMOLOG_SENHA_D8"),
          `admin:owner:${LOJA_VAZIA}`,
        );
        const page = await vazia.newPage();
        await carregarTela(page, "/admin", /O que vamos resolver hoje\?/, tema);
        // o app lê ESTE banco, sem o token na tela (o nome da loja vazia é limpo): a
        // sessão acima saiu do login com a senha sorteada pela fixture DESTA execução
        // (só existe no banco semeado agora) e vai ao localStorage com a chave da URL
        // do E2E_SUPABASE_URL; o /admin só abre logado (o título acima) se o app usar
        // esse mesmo Supabase
        await expect(visivel(page, "Nenhum atendimento hoje.")).toBeVisible({ timeout: 30_000 });
        await capturarD8(page, l, tema, "inicio", "vazio");

        await abrirAba(page, tema, "Dia", "Paula Exemplo");
        await expect(
          l.celular
            ? visivel(page, /Paula Exemplo não tem atendimentos neste dia/)
            : page.getByText("Paula Exemplo").and(page.locator(":not(option)")).first(),
        ).toBeVisible({ timeout: 30_000 });
        await capturarD8(page, l, tema, "agenda", "dia-vazio");

        await abrirAba(page, tema, "Semana", "Paula Exemplo");
        if (l.celular) await expect(visivel(page, "sem atendimentos")).toBeVisible();
        await expect(page.getByRole("tabpanel").first()).toBeVisible();
        await expect(page.getByRole("tabpanel").first()).not.toContainText(/\d+ agend\./);
        await capturarD8(page, l, tema, "agenda", "semana-vazio");

        await carregarTela(page, "/admin/atendimento", /^Central de Atendimento/, tema);
        await expect(
          page.getByRole("status").filter({ hasText: "Nenhuma conversa encontrada" }),
        ).toBeVisible({ timeout: 30_000 });
        await capturarD8(page, l, tema, "atendimento", "vazio");

        await carregarTela(page, "/admin/clientes", /^Clientes$/, tema);
        await expect(page.getByTestId("clientes-vazio")).toContainText("Nenhum cliente ainda.", {
          timeout: 30_000,
        });
        await capturarD8(page, l, tema, "clientes", "vazio");

        await carregarTela(page, "/admin/financeiro", /^Entradas e saídas/, tema);
        await expect(visivel(page, "Nenhum lançamento neste mês.")).toBeVisible({
          timeout: 30_000,
        });
        await capturarD8(page, l, tema, "financeiro", "vazio");
      } finally {
        await vazia.close();
      }

      // 2. a loja da 15a, com os acréscimos da D8: os estados com dado
      const cheia = await abrirContexto(browser, l, tema);
      try {
        await sessaoAoAbrir(
          cheia,
          "e2e-homolog-dona@exemplo.test",
          requireE2EEnv("E2E_HOMOLOG_SENHA"),
          `admin:owner:${LOJA_15A}`,
        );
        const page = await cheia.newPage();
        // a loja da 15a tem nome limpo: a prova de que o app lê ESTE banco é o login
        // com a senha desta execução e o /agendar aberto pelo slug com o token
        // (agendarAteOHorario)
        await carregarTela(page, "/admin", /O que vamos resolver hoje\?/, tema);
        await expect(visivel(page, "Nenhum atendimento hoje.")).toHaveCount(0);
        await capturarD8(page, l, tema, "inicio", "com-dado");

        // o cabeçalho (F3): um só atalho de Conversas e a busca (ícone no celular)
        const cabecalho = page
          .locator("header")
          .filter({ has: page.getByRole("link", { name: "Conversas" }) })
          .first();
        await expect(cabecalho.getByRole("link", { name: "Conversas" })).toHaveCount(1);
        const busca = cabecalho.getByRole("button", {
          name: l.celular ? "Buscar no painel" : /^Buscar\.\.\./,
        });
        await expect(busca).toBeVisible();
        await capturarD8(page, l, tema, "cabecalho", "atalhos-e-busca", cabecalho);
        await busca.click();
        const paleta = page.getByRole("dialog");
        await expect(paleta).toBeVisible();
        await expect(
          paleta.getByPlaceholder("Buscar módulos, clientes, profissionais, agendamentos..."),
        ).toBeVisible();
        await capturarD8(page, l, tema, "cabecalho", "paleta-de-busca");
        await page.keyboard.press("Escape");
        await expect(paleta).toBeHidden();

        await abrirAba(page, tema, "Dia", "Rafael Exemplo");
        // a Agenda abre em hoje: o Rafael atende a Ana Exemplo no dia da fixture da 15a
        // e a Gabi Exemplo no seguinte (a variação que roda depois da meia-noite de
        // Brasília está no dia seguinte); qualquer outro dia reprova
        await expect(visivel(page, clienteDoRafaelHoje())).toBeVisible({ timeout: 30_000 });
        await capturarD8(page, l, tema, "agenda", "dia-com-dado");
        await abrirAba(page, tema, "Semana", "Rafael Exemplo");
        // o mês usa sr-only "N agendamentos" (WCAG 2.5.3); a semana mostra "N agend." — ambos casam
        await expect(page.getByRole("tabpanel").first()).toContainText(/Exemplo|[1-9]\d* agend/, {
          timeout: 30_000,
        });
        await capturarD8(page, l, tema, "agenda", "semana-com-dado");

        // Atendimento (F11): a lista, a conversa aberta e, no celular, a ficha
        await carregarTela(page, "/admin/atendimento", /^Central de Atendimento/, tema);
        const conversa = page.getByRole("button", { name: /Cliente Exemplo 01/ }).first();
        await expect(conversa).toBeVisible({ timeout: 30_000 });
        await expect(page.getByRole("button", { name: /Visitante Exemplo/ }).first()).toBeVisible();
        await capturarD8(page, l, tema, "atendimento", "lista");
        // abrir a conversa é estado da tela, não muda a URL (atendimento.tsx,
        // abrirConversa): o sinal é a mensagem dela à vista
        await conversa.click();
        await expect(visivel(page, "Perfeito, pode ser às 10:00.")).toBeVisible({
          timeout: 30_000,
        });
        await capturarD8(page, l, tema, "atendimento", "conversa-aberta");
        if (l.celular) {
          await page.getByRole("button", { name: "Ficha do cliente" }).click();
          await expect(page.getByRole("button", { name: "Ver conversa" })).toBeVisible();
          await expect(visivel(page, "Perfeito, pode ser às 10:00.")).toHaveCount(0);
          await expect(visivel(page, "Cliente Exemplo 01")).toBeVisible();
          await capturarD8(page, l, tema, "atendimento", "ficha-do-cliente");
        }

        // Clientes (F24): 68 clientes, páginas de 50, e a busca no servidor
        await carregarTela(page, "/admin/clientes", /^Clientes$/, tema);
        await expect(visivel(page, "Mostrando 50 de 68 clientes.")).toBeVisible({
          timeout: 30_000,
        });
        const mais = page.getByRole("button", { name: /^Carregar mais/ });
        await expect(mais).toBeVisible();
        await capturarD8(page, l, tema, "clientes", "primeira-pagina");
        await mais.click();
        await expect(visivel(page, "Mostrando 68 de 68 clientes.")).toBeVisible({
          timeout: 30_000,
        });
        await expect(mais).toHaveCount(0);
        await capturarD8(page, l, tema, "clientes", "apos-carregar-mais");
        await page.getByLabel("Buscar cliente por nome ou telefone").fill("Cliente Exemplo 07");
        await expect(visivel(page, "Cliente Exemplo 07")).toBeVisible({ timeout: 30_000 });
        await expect(visivel(page, "Ana Exemplo")).toHaveCount(0, { timeout: 30_000 });
        await expect(visivel(page, "Cliente Exemplo 08")).toHaveCount(0);
        await capturarD8(page, l, tema, "clientes", "busca-no-servidor");

        await carregarTela(page, "/admin/financeiro", /^Entradas e saídas/, tema);
        await expect(visivel(page, "Corte Exemplo — Ana Exemplo")).toBeVisible({
          timeout: 30_000,
        });
        await capturarD8(page, l, tema, "financeiro", "com-dado");
      } finally {
        await cheia.close();
      }

      // 3. o /agendar (F16), como o cliente, sem nada sair do navegador para gravar
      const publico = await abrirContexto(browser, l, tema, { serviceWorkers: "block" });
      const respondidasNoNavegador: string[] = [];
      const bloqueadas: string[] = [];
      const ehDisponibilidade = criarPortaoDaDisponibilidade(LOJA_15A);
      try {
        // o sendBeacon (contagem anônima de passos) não envia: só anota o endereço
        await publico.addInitScript(() => {
          const anotados: string[] = [];
          Object.defineProperty(window, "__beaconsDoTeste", { value: anotados });
          navigator.sendBeacon = (url: string | URL) => {
            anotados.push(new URL(String(url), location.href).pathname);
            return true;
          };
        });
        await publico.route("**/*", async (rota) => {
          const req = rota.request();
          const metodo = req.method();
          if (metodo === "GET" || metodo === "HEAD" || metodo === "OPTIONS") return rota.fallback();
          const caminho = new URL(req.url()).pathname;
          if (caminho === "/api/public/booking") {
            respondidasNoNavegador.push(`${metodo} ${caminho}`);
            return rota.fulfill({ status: 409, json: { code: "BOOKING_CONFLICT" } });
          }
          if (caminho === "/api/public/marketplace-event") {
            respondidasNoNavegador.push(`${metodo} ${caminho}`);
            return rota.fulfill({ status: 204 });
          }
          const leitura =
            metodo === "POST" &&
            (LEITURAS_POR_POST.some((re) => re.test(caminho)) ||
              // a disponibilidade do dia, a única função do servidor chamada por POST
              // no /agendar; só lê. Reconhecida pelo contrato do corpo e por um único
              // endereço de função (o primeiro que cumpre o contrato)
              ehDisponibilidade(caminho, req.postData() ?? ""));
          if (leitura) return rota.fallback();
          bloqueadas.push(`${metodo} ${caminho}`);
          return rota.abort("blockedbyclient");
        });
        let page = await publico.newPage();

        // o dia em que o profissional não atende (a folga da fixture)
        // o dia exato do bloqueio, lido no banco pelo executor: recalcular "daqui a 2
        // dias" aqui erraria o dia quando a execução passa da meia-noite de Brasília
        const folga = requireE2EEnv("E2E_HOMOLOG_FOLGA_D8");
        expect(folga, "dia da folga (AAAA-MM-DD)").toMatch(/^\d{4}-\d{2}-\d{2}$/);
        await agendarAteOHorario(page, tema, "Bruna Exemplo", folga);
        await expect(visivel(page, "Bruna Exemplo não atende neste dia.")).toBeVisible({
          timeout: 30_000,
        });
        await capturarD8(page, l, tema, "agendar", "dia-sem-horario");

        // o 409 na confirmação: volta ao horário do mesmo dia, com o aviso fixo. Aba
        // nova: o rascunho do /agendar (sessionStorage da aba) reabriria a escolha
        // anterior ao recarregar
        const beacons = await beaconsDa(page);
        await page.close();
        page = await publico.newPage();
        await agendarAteOHorario(page, tema, "Rafael Exemplo", diaNaLoja(1));
        await expect(page.getByRole("button", { name: "08:00", exact: true })).toBeVisible({
          timeout: 30_000,
        });
        await page.getByRole("button", { name: "08:00", exact: true }).click();
        await expect(page.getByRole("heading", { name: "Seus dados" })).toBeVisible();
        await page.getByLabel(/^nome$/i).fill("Cliente Exemplo Novo");
        await page.getByLabel(/^telefone$/i).fill("61900000298");
        await page.getByRole("button", { name: /Finalizar agendamento|Agendar e pagar/i }).click();
        const aviso = page.getByTestId("aviso-horario-ocupado");
        await expect(aviso).toBeVisible({ timeout: 30_000 });
        await expect(aviso).toBeFocused();
        await expect(aviso).toContainText("Nada foi agendado.");
        await expect(page.getByRole("heading", { name: "Escolha o horário" })).toBeVisible();
        await capturarD8(page, l, tema, "agendar", "aviso-409");

        // nenhuma gravação saiu: a confirmação foi respondida aqui (uma vez), nada
        // foi bloqueado por ser desconhecido e os beacons não enviaram
        expect(respondidasNoNavegador.filter((r) => r.endsWith("/api/public/booking"))).toEqual([
          "POST /api/public/booking",
        ]);
        expect(bloqueadas, "gravação desconhecida tentada no /agendar").toEqual([]);
        beacons.push(...(await beaconsDa(page)));
        expect(beacons.filter((b) => b !== "/api/public/marketplace-event")).toEqual([]);
      } finally {
        await publico.close();
      }
      appendFileSync(requireE2EEnv("E2E_HOMOLOG_MARCA_D8"), `${l.width}-${tema}:${TOKEN}\n`);
    });
