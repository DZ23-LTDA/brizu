import { writeFileSync } from "node:fs";
import { test, expect, type Browser, type Page } from "@playwright/test";
import { diaAlvo, diasAte, LOJA, PROFISSIONAL, SERVICO } from "./support/agendamento";
import { recusaDoCaptcha } from "./support/captcha";
import { entrar } from "./support/equipe-de-teste";
import { chavePublica, sessaoPelaApi, urlDoSupabase } from "./support/sessao-pela-api";
import { assertMutableE2ETarget, requireE2EEnv } from "./support/safety";

/**
 * Agendamento público ponta a ponta — o fluxo que sustenta o produto (TEC-12).
 *
 * Dois usuários DIFERENTES: um cliente sem vínculo com a loja (não é dono,
 * membro nem ficha de cliente) reserva; a dona, em outro contexto de navegador,
 * reencontra a reserva na Agenda. Antes o mesmo usuário fazia os dois papéis, e
 * um dono passando por cliente mascara erro de autorização
 * (fixtures/cliente-comum.sql). O horário ocupado e o livre vêm semeados pela
 * fixture no mesmo profissional, serviço e data, e o teste confere os dois.
 *
 * Roteiro que prepara o banco e roda este spec:
 * scripts/e2e/agendamento-banco-local.sh (PC e job banco-descartavel do CI).
 */

const PRECO = new RegExp(process.env.E2E_BOOK_PRICE ?? "R\\$\\s?50");
// token desta execução no nome da loja (fixture): a página do APP tem de mostrá-lo
const TOKEN = process.env.E2E_BOOK_TOKEN;

test.describe.configure({ mode: "serial" });

/**
 * Prova de que o app lê o MESMO banco da fixture: o título da página pública
 * traz o nome da loja com o token desta execução. Vem antes de qualquer login
 * ou reserva; um app ligado a outro banco para aqui.
 */
async function conferirBancoDoApp(page: Page) {
  if (!TOKEN) return;
  await page.goto(`/agendar/${LOJA}`);
  await expect(page).toHaveTitle(new RegExp(TOKEN), { timeout: 30_000 });
}

/** Sessão nova de verdade: outro contexto de navegador, sem cookies nem storage. */
async function outroNavegador(browser: Browser) {
  const contexto = await browser.newContext({
    baseURL: test.info().project.use.baseURL,
    timezoneId: "America/Sao_Paulo",
    locale: "pt-BR",
  });
  return { contexto, page: await contexto.newPage() };
}

/**
 * Linhas que a API (PostgREST, com a RLS) entrega a quem tem este token. 403
 * conta como nenhuma linha (recusa por privilégio); outro status derruba o teste,
 * inclusive 401: token inválido não pode passar por negação.
 */
async function linhasPelaApi(token: string, tabela: string): Promise<number> {
  const r = await fetch(`${urlDoSupabase()}/rest/v1/${tabela}?select=id&limit=50`, {
    headers: { apikey: chavePublica(), authorization: `Bearer ${token}` },
  });
  if (r.status === 403) return 0;
  expect(r.status, `leitura de ${tabela} pela API`).toBe(200);
  return ((await r.json()) as unknown[]).length;
}

// o que o cliente sem vínculo não pode ler de loja nenhuma: agendamentos (o
// ocupado das 10:00 é de outra ficha), fichas de clientes e a equipe
const TABELAS_DA_LOJA = ["appointments", "clients", "shop_members"];

/**
 * Prazo total do finalizar(): a jornada tem 240 s e ainda precisa da Agenda da
 * dona depois da reserva. Nenhuma espera passa do que resta dele.
 */
const PRAZO_FINALIZAR_MS = 120_000;

/**
 * Clica em "Finalizar agendamento" até a reserva sair. Com o captcha (Turnstile)
 * ligado, o clique antes de o token chegar só mostra "Confirme que você não é um
 * robô", e o servidor pode recusar o token (403 CAPTCHA_REQUIRED, 503
 * CAPTCHA_UNAVAILABLE) antes de reservar: nos dois casos espera e tenta de novo.
 * Sem captcha, a primeira tentativa vale. Tudo dentro de PRAZO_FINALIZAR_MS.
 */
async function finalizar(page: Page) {
  const fim = Date.now() + PRAZO_FINALIZAR_MS;
  const resta = () => Math.max(0, fim - Date.now());
  const robo = page.getByText(/confirme que você não é um robô/i).first();
  const ehReserva = (url: string, metodo: string) =>
    new URL(url).pathname === "/api/public/booking" && metodo === "POST";
  // um POST que já saiu nunca é repetido por outro clique (seria outra reserva),
  // salvo a recusa do captcha, que sai antes de qualquer reserva
  let enviado: import("@playwright/test").Request | null = null;
  page.on("request", (r) => {
    if (!enviado && ehReserva(r.url(), r.method())) enviado = r;
  });
  while (resta() > 0) {
    const espera = Math.max(1, Math.min(30_000, resta()));
    const reserva = page
      .waitForResponse((r) => ehReserva(r.url(), r.request().method()), { timeout: espera })
      .catch(() => null);
    // as duas esperas têm catch próprio: a que perder a corrida não vira
    // rejeição sem tratamento depois
    const aviso = robo
      .waitFor({ timeout: espera })
      .then(() => "captcha" as const)
      .catch(() => null);
    await page
      .getByRole("button", { name: /finalizar agendamento/i })
      .click({ timeout: Math.max(1, Math.min(15_000, resta())) });
    const primeiro = await Promise.race([reserva, aviso]);
    let resposta = primeiro && primeiro !== "captcha" ? primeiro : null;
    const jaFoi = enviado as import("@playwright/test").Request | null;
    if (!resposta && jaFoi) {
      // a espera pela resposta do POST que já saiu também cabe no prazo
      let relogio: ReturnType<typeof setTimeout> | undefined;
      resposta = await Promise.race([
        jaFoi.response().catch(() => null),
        new Promise<null>((ok) => {
          relogio = setTimeout(() => ok(null), Math.max(1, resta()));
        }),
      ]).finally(() => clearTimeout(relogio));
      if (!resposta) throw new Error("a reserva foi enviada e ficou sem resposta no prazo");
    }
    if (resposta) {
      const corpo: unknown = await resposta.json().catch(() => null);
      if (!recusaDoCaptcha(resposta.status(), corpo)) return resposta;
      // recusada pelo captcha: nada foi reservado; o próximo clique pode enviar
      enviado = null;
    } else if (primeiro === null) {
      // as esperas venceram junto com o prazo total: é o prazo, não o clique
      if (resta() === 0) break;
      throw new Error("o clique em Finalizar não enviou a reserva nem pediu o captcha");
    }
    await robo
      .waitFor({ state: "detached", timeout: Math.max(1, Math.min(15_000, resta())) })
      .catch(() => undefined);
    await page.waitForTimeout(Math.min(2_000, resta()));
  }
  throw new Error(`o captcha não liberou a reserva em ${PRAZO_FINALIZAR_MS / 1000} s`);
}

test("visitante anônimo carrega o catálogo real da loja", async ({ page }) => {
  await conferirBancoDoApp(page);
  await page.goto(`/agendar/${LOJA}`);

  await expect(page).toHaveURL(new RegExp(`/agendar/${LOJA}$`));
  await expect(page.getByText(SERVICO).first()).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText(PRECO).first()).toBeVisible();
  await expect(page.getByText(/passo 1 de 4/i)).toBeVisible();
});

// lerValorDoServico (src/lib/agenda/valor-do-servico.server.ts) conta com isto para "qualquer profissional":
// o filtro no vínculo só esvazia a lista; se tirasse o serviço, a reserva responderia "serviço inexistente"
test("a API devolve o serviço com o preço dele quando nenhum vínculo casa com o filtro", async () => {
  const dona = await sessaoPelaApi(
    requireE2EEnv("E2E_DONA_EMAIL"),
    requireE2EEnv("E2E_DONA_SENHA"),
  );
  const ler = async (busca: string) => {
    const r = await fetch(`${urlDoSupabase()}/rest/v1/services?${busca}`, {
      headers: { apikey: chavePublica(), authorization: `Bearer ${dona.access_token}` },
    });
    expect(r.status, "leitura dos serviços pela API").toBe(200);
    return (await r.json()) as Array<Record<string, unknown>>;
  };
  // controle: um serviço que TEM profissional
  const [comVinculo] = await ler("select=id,price,professional_services!inner(service_id)&limit=1");
  expect(comVinculo, "a semente tem serviço com profissional").toBeTruthy();
  expect(
    await ler(
      "select=id,price,professional_services(price,duration_minutes)" +
        `&id=eq.${String(comVinculo.id)}` +
        "&professional_services.professional_id=eq.00000000-0000-0000-0000-000000000000",
    ),
  ).toEqual([{ id: comVinculo.id, price: comVinculo.price, professional_services: [] }]);
});

test("cliente sem vínculo não vê o horário ocupado, reserva o livre e a dona o reencontra", async ({
  page,
  browser,
}) => {
  // duas sessões, reserva e Agenda: bem mais que os 30 s padrão de um teste
  test.setTimeout(240_000);
  assertMutableE2ETarget("public booking authenticated journey");
  const clienteEmail = requireE2EEnv("E2E_CLIENTE_EMAIL");
  const clienteSenha = requireE2EEnv("E2E_CLIENTE_SENHA");
  const donaEmail = requireE2EEnv("E2E_DONA_EMAIL");
  const donaSenha = requireE2EEnv("E2E_DONA_SENHA");
  const horaOcupada = process.env.E2E_HORA_OCUPADA ?? "10:00";
  const horaLivre = process.env.E2E_HORA_LIVRE ?? "10:30";
  // a MESMA data da fixture e da conferência no banco (cruzar a meia-noite não a muda)
  const dia = diaAlvo();
  const nomeCliente = `Cliente E2E ${Date.now().toString(36)}`;
  // sem o token não há prova de que o app lê o banco semeado: a jornada não roda
  requireE2EEnv("E2E_BOOK_TOKEN");
  await conferirBancoDoApp(page);

  // cliente comum: sem loja, o único contexto é "Minha conta"
  await entrar(page, clienteEmail, clienteSenha, /minha conta/i);
  await expect(page).not.toHaveURL(/\/admin/);

  // negação no SERVIDOR (TEC-12, MÉDIO do Codex r3), antes de reservar: com a
  // sessão do cliente sem vínculo, a API não entrega nenhuma linha de agendamento,
  // ficha ou equipe. Controle: a dona lê as mesmas tabelas e recebe linhas (a
  // leitura vazia do cliente não é tabela errada nem filtro vazio)
  const tokenCliente = (await sessaoPelaApi(clienteEmail, clienteSenha)).access_token;
  const tokenDona = (await sessaoPelaApi(donaEmail, donaSenha)).access_token;
  for (const tabela of TABELAS_DA_LOJA) {
    expect(await linhasPelaApi(tokenDona, tabela), `controle: a dona lê ${tabela}`).toBeGreaterThan(
      0,
    );
    expect(await linhasPelaApi(tokenCliente, tabela), `o cliente sem vínculo lê ${tabela}`).toBe(0);
  }

  await page.goto(`/agendar/${LOJA}`);
  await page.getByText(SERVICO).first().click();
  await expect(page.getByText(PROFISSIONAL).first()).toBeVisible({ timeout: 30_000 });
  await page.getByText(PROFISSIONAL).first().click();

  // a lista de dias começa HOJE no fuso da loja: o índice é a distância até a
  // data-alvo, medida agora (se a meia-noite passou, o índice diminui)
  await expect(page.getByRole("heading", { name: /escolha a data/i })).toBeVisible();
  const dias = page
    .getByRole("heading", { name: /escolha a data/i })
    .locator("..")
    .getByRole("button");
  // o passo do horário mostra a data escolhida ("quinta-feira, 10 de dezembro"):
  // só segue com a data-alvo na tela. Se a virada do dia desalinhou a lista
  // (ela se atualiza a cada minuto), troca a data e mede o índice de novo
  // texto exato do passo (date-fns "EEEE, d 'de' MMMM" em pt-BR), a partir da
  // data-alvo ao meio-dia UTC (o dia da semana não depende do fuso aqui)
  const meioDia = new Date(`${dia}T12:00:00Z`);
  const partes = (opcoes: Intl.DateTimeFormatOptions) =>
    meioDia.toLocaleDateString("pt-BR", { ...opcoes, timeZone: "UTC" });
  const dataEsperada = `${partes({ weekday: "long" })}, ${Number(dia.slice(8, 10))} de ${partes({ month: "long" })}`;
  const tituloDoHorario = page.getByRole("heading", { name: /escolha o horário/i });
  // o parágrafo da data é o primeiro do passo do horário (logo abaixo do título)
  const dataDoPasso = tituloDoHorario.locator("..").locator("p").first();
  for (let tentativa = 0; ; tentativa += 1) {
    const indice = diasAte(dia);
    // mesma janela da fixture: de amanhã a hoje + 12
    expect(indice, `a data ${dia} tem de estar entre amanhã e hoje + 12`).toBeGreaterThan(0);
    expect(indice).toBeLessThanOrEqual(12);
    await dias.nth(indice).click();
    await expect(tituloDoHorario).toBeVisible();
    const certa = await expect(dataDoPasso)
      .toHaveText(dataEsperada, { timeout: 10_000 })
      .then(() => true)
      .catch(() => false);
    if (certa) break;
    expect(tentativa, `a tela não mostrou ${dia} depois de escolher a data`).toBeLessThan(2);
    await page.getByRole("button", { name: /trocar data/i }).click();
    await expect(page.getByRole("heading", { name: /escolha a data/i })).toBeVisible();
  }

  const horarios = page.getByRole("button", { name: /^\d{2}:\d{2}$/ });
  await expect(horarios.first()).toBeVisible({ timeout: 30_000 });
  // o ocupado não é oferecido (a grade pública só lista livres) e o livre é
  const ocupado = page.getByRole("button", { name: horaOcupada, exact: true });
  await expect(ocupado).toHaveCount(0);
  const livre = page.getByRole("button", { name: horaLivre, exact: true });
  await expect(livre).toBeVisible();
  await expect(livre).toBeEnabled();
  await livre.click();

  await expect(page.getByRole("heading", { name: /seus dados/i })).toBeVisible();
  await page.getByLabel(/^nome$/i).fill(nomeCliente);
  await page.getByLabel(/^telefone$/i).fill("61988887777");

  const resposta = await finalizar(page);
  const pedido = resposta.request().postDataJSON() as { starts_at: string };
  const corpo = (await resposta.json()) as { ok?: boolean; appointment_id?: string };

  expect(resposta.status()).toBe(201);
  // o pedido saiu para o horário livre semeado: a data-alvo às 10:30 no fuso da
  // loja (Brasil sem horário de verão: sempre -03:00)
  expect(Date.parse(pedido.starts_at)).toBe(Date.parse(`${dia}T${horaLivre}:00-03:00`));
  expect(corpo.ok).toBe(true);
  expect(corpo.appointment_id).toMatch(
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
  );
  await expect(
    page.getByRole("heading", { name: /agendamento (solicitado|confirmado)/i }),
  ).toBeVisible();
  // o executor confere no banco que este MESMO id foi gravado na loja e hora certas
  if (process.env.E2E_RESULTADO) {
    writeFileSync(
      process.env.E2E_RESULTADO,
      JSON.stringify({
        appointment_id: corpo.appointment_id,
        starts_at: pedido.starts_at,
        cliente: nomeCliente,
      }),
    );
  }

  // a dona, em OUTRO navegador (outro usuário, outra sessão), acha a reserva
  const { contexto, page: dona } = await outroNavegador(browser);
  try {
    await entrar(dona, donaEmail, donaSenha, /\(dono\)/i);
    await dona.goto("/admin/agenda");
    await expect(dona).toHaveURL((url) => url.pathname === "/admin/agenda");
    const diaDaReserva = new Date(pedido.starts_at).toLocaleDateString("en-CA", {
      timeZone: "America/Sao_Paulo",
    });
    await dona.getByLabel("Data").fill(diaDaReserva);
    await expect(dona.getByText(nomeCliente, { exact: true }).first()).toBeVisible({
      timeout: 30_000,
    });
  } finally {
    // a tela da dona vai junto no relatório (a foto automática é a da cliente)
    await dona
      .screenshot({ path: test.info().outputPath("dona.png"), fullPage: true })
      .catch(() => undefined);
    await contexto.close();
  }
});
