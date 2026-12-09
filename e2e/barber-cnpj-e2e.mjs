/**
 * Onboarding Brizu (/comecar) com CNPJ: fuso pré-selecionado, autopreenchimento
 * do endereço pelo CNPJ e criação da loja.
 * Conta: o roteiro cria a PRÓPRIA conta sintética (e-mail cnpj-qa-<sufixo>@exemplo.test,
 * senha aleatória que nunca é impressa) e a loja "Barbearia CNPJ QA <sufixo>",
 * com o mesmo sufixo aleatório (48 bits). ESCREVE só no ambiente LOCAL e, ao
 * final, com sucesso ou falha em qualquer ponto, apaga no banco local exatamente
 * essa conta e essa loja (try/finally), nada além delas.
 * Travas: o app tem de estar em loopback (localhost, 127.0.0.1, [::1]); o
 * pedido de cadastro só sai (conferido ANTES, no navegador) para um Supabase em
 * loopback publicado por contêiner do mesmo projeto Docker Compose do banco da
 * limpeza; a conta tem de aparecer no banco
 * local logo depois do cadastro (senão o roteiro para antes de criar a loja); e o
 * e-mail sintético não pode existir antes (senão nada é criado nem apagado).
 * Banco: contêiner do Postgres local em E2E_DB_CONTAINER (padrão brizu-supabase-db).
 */
import { execFileSync } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import pw from "playwright";
import {
  obterBase,
  registrarSegredo,
  aoEncerrar,
  ocultarSegredos,
  esperarSeletor,
  esperarUrl,
  talvezCondicao,
  talvezUrl,
  talvezTexto,
  esperarCondicao,
  esperarRedeOciosa,
  imprimirResultado,
} from "./_ambiente.mjs";
const { chromium } = pw;
const BASE = obterBase();
const loopback = (hostname) => ["localhost", "127.0.0.1", "[::1]", "::1"].includes(hostname);
// a conta e a loja sintéticas só podem ser apagadas no banco local: fora de
// loopback o roteiro não roda (nem com a confirmação de produção dos outros)
if (!loopback(new URL(BASE).hostname)) {
  throw new Error(
    "barber-cnpj-e2e só roda em loopback (localhost, 127.0.0.1, [::1]): ele cria e apaga conta e loja sintéticas.",
  );
}
const DB_CONTAINER = (process.env.E2E_DB_CONTAINER || "brizu-supabase-db").trim();

// identidade sintética desta execução: o sufixo marca a conta E a loja
const SUFIXO = randomUUID().replace(/-/g, "").slice(0, 12);
const SINTETICA = {
  email: `cnpj-qa-${SUFIXO}@exemplo.test`,
  senha: randomBytes(18).toString("base64url") + "Aa1!",
  loja: `Barbearia CNPJ QA ${SUFIXO}`,
};
registrarSegredo(SINTETICA.senha);

/** Roda SQL no Postgres local, com o e-mail e o nome da loja como variáveis do psql. */
function psqlLocal(sql) {
  return execFileSync(
    "docker",
    [
      "exec",
      "-i",
      DB_CONTAINER,
      "psql",
      "-U",
      "postgres",
      "-d",
      "postgres",
      "-qtA",
      "-v",
      "ON_ERROR_STOP=1",
      "-v",
      `e=${SINTETICA.email}`,
      "-v",
      `n=${SINTETICA.loja}`,
      "-f",
      "-",
    ],
    { input: sql, encoding: "utf8", stdio: ["pipe", "pipe", "pipe"], timeout: 60000 },
  );
}
/**
 * O endpoint do Supabase que vai receber o cadastro é o do banco da limpeza?
 * Exige loopback e que a porta seja publicada por UM contêiner do mesmo projeto
 * Docker Compose de E2E_DB_CONTAINER. Devolve null se sim, ou o motivo.
 */
function mesmoBancoDaLimpeza(destino) {
  if (!loopback(destino.hostname)) return `Supabase em ${destino.host}, fora de loopback`;
  const porta = destino.port || (destino.protocol === "https:" ? "443" : "80");
  const docker = (...args) =>
    execFileSync("docker", args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
  const projeto = (nome) =>
    docker("inspect", "-f", '{{ index .Config.Labels "com.docker.compose.project" }}', nome);
  try {
    const publicam = docker("ps", "--filter", `publish=${porta}`, "--format", "{{.Names}}")
      .split("\n")
      .filter(Boolean);
    if (publicam.length !== 1) return `porta ${porta} publicada por ${publicam.length} contêineres`;
    const doBanco = projeto(DB_CONTAINER);
    const doSupabase = projeto(publicam[0]);
    if (!doBanco || doBanco === "<no value>" || doSupabase !== doBanco) {
      return `o Supabase da porta ${porta} (${publicam[0]}) não é do projeto do banco ${DB_CONTAINER}`;
    }
    return null;
  } catch (e) {
    return "não foi possível conferir os contêineres: " + (e && e.message ? e.message : e);
  }
}

const numero = (saida, chave) =>
  Number((saida.match(new RegExp(`^${chave}=(\\d+)$`, "m")) || [])[1]);
/** Quantas contas e lojas sintéticas desta execução existem no banco local. */
const restam = () =>
  numero(
    psqlLocal(`SELECT 'restam=' || ((SELECT count(*) FROM auth.users WHERE email = :'e')
  + (SELECT count(*) FROM public.shops WHERE name = :'n'));`),
    "restam",
  );

/**
 * Apaga, no banco local, a loja e a conta sintéticas DESTA execução: só a conta
 * com o e-mail exato do sufixo e só a loja dela com o nome exato do sufixo. Se a
 * conta tiver qualquer outra loja, nada é apagado (a transação inteira volta).
 * Devolve quantas lojas e contas foram apagadas.
 */
function limparSintetica() {
  if (!/^[0-9a-f]{12}$/.test(SUFIXO)) throw new Error("sufixo sintético inválido");
  const saida = psqlLocal(`
BEGIN;
CREATE TEMP TABLE alvo ON COMMIT DROP AS
  SELECT id FROM auth.users WHERE email = :'e';
CREATE TEMP TABLE outras_lojas ON COMMIT DROP AS
  SELECT s.id FROM public.shops s JOIN alvo a ON s.owner_id = a.id WHERE s.name <> :'n';
DO $$
BEGIN
  IF (SELECT count(*) FROM alvo) > 1 THEN
    RAISE EXCEPTION 'mais de uma conta com o e-mail sintético';
  END IF;
  IF EXISTS (SELECT 1 FROM outras_lojas) THEN
    RAISE EXCEPTION 'a conta sintética tem loja que não é a desta execução';
  END IF;
END $$;
WITH x AS (DELETE FROM public.shops WHERE owner_id IN (SELECT id FROM alvo) AND name = :'n' RETURNING 1)
  SELECT 'lojas=' || count(*) FROM x;
WITH x AS (DELETE FROM auth.users WHERE id IN (SELECT id FROM alvo) RETURNING 1)
  SELECT 'contas=' || count(*) FROM x;
COMMIT;
`);
  return { lojas: numero(saida, "lojas"), contas: numero(saida, "contas") };
}

// antes de criar qualquer coisa: o banco local responde e o e-mail sintético
// ainda não existe (com ele já lá, a conta não seria desta execução)
if (restam() !== 0) {
  throw new Error(
    "já existe conta ou loja com a identidade sintética desta execução; nada foi criado.",
  );
}

// se o processo cair por erro não tratado, SIGINT ou SIGTERM, o `finally` abaixo
// não roda: a mesma limpeza roda antes de sair (uma passada, síncrona)
// (duas passadas com 2 s entre elas, para pegar uma gravação em voo, como o
// cadastro ou a criação da loja que o servidor termine logo depois)
// Cada passada é protegida sozinha: a falha de uma não impede a outra.
const removerLimpezaDeEmergencia = aoEncerrar(() => {
  const falhas = [];
  const passada = () => {
    try {
      limparSintetica();
    } catch (e) {
      falhas.push(String(e && (e.stderr || e.message) ? e.stderr || e.message : e).split("\n")[0]);
    }
  };
  passada();
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 2000);
  passada();
  let sobra = "?";
  try {
    sobra = String(restam());
  } catch {
    // sem banco para reconferir: fica "?", que o operador lê como não confirmado
  }
  console.error(
    `[e2e] limpeza de emergência: restam=${sobra}` +
      (falhas.length ? ` falhas=${ocultarSegredos(falhas.join(" | "))}` : ""),
  );
});

const R = {};
let bancoLocalConfirmado = false;
const browser = await chromium.launch({ args: ["--no-sandbox"] });
let page;
try {
  page = await (await browser.newContext()).newPage();

  // cadastro da conta sintética pela própria tela (o Supabase local confirma o
  // e-mail na hora); o cadastro leva a /comecar
  await page.goto(BASE + "/login?cadastro=1", { waitUntil: "domcontentloaded" });
  await esperarSeletor(page, "#email", { timeout: 45000 });
  await page.fill("#email", SINTETICA.email);
  await page.fill("#password", SINTETICA.senha);
  // ANTES de o cadastro sair: o pedido só segue se for para um Supabase em
  // loopback cuja porta é publicada por um contêiner do MESMO projeto Docker
  // Compose do banco que a limpeza usa. Qualquer outro destino é abortado no
  // navegador, sem criar conta em lugar nenhum.
  let cadastroBarrado = null;
  let cadastroLiberado = false;
  await page.route(/\/auth\/v1\/signup(\?|$)/, async (route) => {
    const destino = new URL(route.request().url());
    cadastroBarrado = mesmoBancoDaLimpeza(destino);
    if (cadastroBarrado) return route.abort();
    cadastroLiberado = true;
    return route.continue();
  });
  await page
    .locator("form")
    .filter({ has: page.locator("#email") })
    .locator("button[type=submit]")
    .click();
  await esperarCondicao(async () => cadastroLiberado || cadastroBarrado !== null, {
    timeout: 45000,
    descricao: "pedido de cadastro",
  });
  if (cadastroBarrado) throw new Error(`cadastro barrado antes de sair: ${cadastroBarrado}`);
  await esperarUrl(page, (u) => /\/comecar\/?$/.test(u.pathname), { timeout: 45000 });
  // a conta tem de estar no banco que a limpeza enxerga, antes de criar a loja
  if (restam() !== 1) {
    throw new Error("a conta criada não apareceu no banco local; o roteiro parou antes da loja.");
  }
  bancoLocalConfirmado = true;

  // o CNPJ começa recolhido em "Mais dados (opcional)": a tela está pronta com o nome
  await page.waitForSelector("#comecar-nome", { timeout: 15000 });
  // Era 2,5 s fixos de assentamento: espera (até 5 s) o fuso aparecer preenchido.
  await talvezCondicao(
    async () =>
      /Bras|GMT|Paulo/i.test(await page.locator("#comecar-timezone").innerText({ timeout: 500 })),
    { timeout: 5000 },
  );
  // timezone preselected?
  const tz = await page
    .locator("#comecar-timezone")
    .innerText()
    .catch(() => "");
  R.TIMEZONE_AUTOSELECT = /Bras|GMT|Paulo/i.test(tz) ? "PASS" : "CHECK: " + tz;
  // CNPJ autofill
  // CNPJ, endereço e WhatsApp ficam no bloco "Mais dados (opcional)" (G6, item 3)
  // abre pelo toque no resumo, como a pessoa faz no celular
  // (só clica se estiver fechado: o bloco abre sozinho quando um campo dele tem erro)
  if (!(await page.locator("[data-testid=comecar-mais-dados]").evaluate((d) => d.open))) {
    await page.locator("[data-testid=comecar-mais-dados] summary").click();
  }
  await page.locator("#comecar-cnpj").waitFor({ state: "visible", timeout: 10000 });
  await page.fill("#comecar-cnpj", "00.000.000/0001-91");
  // Era 4 s fixos: espera (até 20 s) o provedor de CNPJ preencher nome, cidade e
  // UF — exatamente os campos que a checagem abaixo exige.
  await talvezCondicao(
    async () => {
      for (const sel of ["#comecar-nome", "#comecar-cidade", "#comecar-uf"]) {
        if (!(await page.inputValue(sel, { timeout: 1000 })).trim()) return false;
      }
      return true;
    },
    { timeout: 20000, descricao: "autopreenchimento do CNPJ" },
  );
  R.cnpjStatus = await page
    .locator("text=/Dados encontrados|CNPJ/i")
    .first()
    .innerText()
    .catch(() => "");
  R.nome = await page.inputValue("#comecar-nome").catch(() => "");
  R.cidade = await page.inputValue("#comecar-cidade").catch(() => "");
  R.uf = await page.inputValue("#comecar-uf").catch(() => "");
  R.endereco = await page.inputValue("#comecar-endereco").catch(() => "");
  R.CNPJ_ADDRESS_AUTOFILL = R.nome && R.cidade && R.uf ? "PASS" : "CHECK";
  // TEC-09: a loja é criada com CNPJ ALFANUMÉRICO (exemplo sintético do manual da
  // Receita), digitado com máscara e em minúsculas. A consulta ao provedor pode
  // falhar para esse formato: o CNPJ digitado fica e o resto segue manual. A
  // consulta roda ANTES de preencher nome, cidade e UF, para um eventual
  // autopreenchimento não sobrescrever o que o roteiro escreve depois.
  const ALFA_CRIACAO = { digitado: "12.abc.345/01de-35", canonico: "12ABC34501DE35" };
  const ALFA_EDICAO = { digitado: "zq.9te.c09/a0b1-25", canonico: "ZQ9TEC09A0B125" };
  /**
   * Blur no campo e espera a RESPOSTA da consulta do CNPJ ao servidor, com o
   * identificador canônico no pedido (sem consulta, falha: não há PASS sem a
   * consulta ter acontecido); depois espera o indicador de consulta sumir.
   */
  const consultarCnpj = async (campo, canonico, carregando) => {
    const resposta = page.waitForResponse(
      (r) =>
        r.url().includes("_serverFn") &&
        (r.url().includes(canonico) || (r.request().postData() ?? "").includes(canonico)),
      { timeout: 20000 },
    );
    await campo.blur();
    await resposta;
    await esperarCondicao(async () => (await carregando.count()) === 0, {
      timeout: 20000,
      descricao: "fim da consulta do CNPJ",
    });
  };
  const campoComecar = page.locator("#comecar-cnpj");
  await campoComecar.fill(ALFA_CRIACAO.digitado);
  await consultarCnpj(campoComecar, ALFA_CRIACAO.canonico, page.getByText("Consultando CNPJ..."));
  R.CNPJ_ALFA_DIGITADO_MANTIDO =
    (await campoComecar.inputValue()) === ALFA_CRIACAO.digitado ? "PASS" : "CHECK";
  // a mensagem do campo (logo abaixo dele) não pode ser a de CNPJ inválido
  R.CNPJ_ALFA_SEM_ERRO_DE_FORMATO = /CNPJ inválido/i.test(
    await page
      .locator("#comecar-cnpj + p")
      .innerText()
      .catch(() => "CNPJ inválido (mensagem do campo não encontrada)"),
  )
    ? "CHECK"
    : "PASS";
  // o nome da loja leva o sufixo desta execução: o endereço da página (slug) vem
  // dele, e é por ele (com a conta) que a limpeza acha a loja
  await page.fill("#comecar-nome", SINTETICA.loja);
  // o ramo é obrigatório; cidade e UF ficam vazias se o provedor do CNPJ falhar
  await page.getByRole("checkbox", { name: "Barbearia", exact: true }).check();
  if (!(await page.inputValue("#comecar-cidade")).trim())
    await page.fill("#comecar-cidade", "São Paulo");
  if (!(await page.inputValue("#comecar-uf")).trim()) await page.fill("#comecar-uf", "SP");
  // create
  await esperarSeletor(page, "[data-testid=comecar-criar]");
  await page.locator("[data-testid=comecar-criar]").click();
  // Era 7 s fixos: espera sair de /comecar e o painel mostrar texto de dashboard.
  await talvezUrl(page, (u) => !/\/comecar\/?$/.test(u.pathname), { timeout: 30000 });
  await talvezTexto(page, /Hoje|Agenda|Painel|Faturamento|Dashboard/i, { timeout: 20000 });
  R.finalUrl = page.url();
  const body = await page.evaluate(() => document.body.innerText);
  R.reachedDashboard =
    /Hoje|Agenda|Painel|Faturamento|Dashboard/i.test(body) && !/Crie sua barbearia/i.test(body)
      ? "PASS"
      : "CHECK";

  // TEC-09: o valor GRAVADO, relido do banco pela tela de configurações (dados
  // sensíveis da loja, só para a dona), sai igual ao normalizado. Erro aqui vira
  // relatório (CNPJ_ALFA_ERRO) e saída com erro, sem engolir a causa.
  const CAMPO_CNPJ = 'input[placeholder="00.000.000/0000-00"]';
  const cnpjSalvo = async () => {
    await page.goto(BASE + "/admin/configuracoes", { waitUntil: "domcontentloaded" });
    // o CNPJ fica na aba de contato
    await page.getByRole("tab", { name: "Contato & Endereço" }).click();
    // o campo só fica editável depois de a leitura dos dados sensíveis voltar
    await esperarCondicao(async () => !(await page.locator(CAMPO_CNPJ).isDisabled()), {
      timeout: 30000,
      descricao: "dados sensíveis da loja carregados",
    });
    return page.inputValue(CAMPO_CNPJ);
  };
  try {
    const lidoNaCriacao = await cnpjSalvo();
    R.CNPJ_ALFA_GRAVADO_NA_CRIACAO =
      lidoNaCriacao === ALFA_CRIACAO.canonico ? "PASS" : "CHECK: " + lidoNaCriacao;
    // edição: outro CNPJ alfanumérico, com máscara e minúsculas, salvo e relido
    const campoConfig = page.locator(CAMPO_CNPJ);
    // bloco do campo (rótulo, campo com o indicador de consulta e mensagem de erro)
    const blocoConfig = campoConfig.locator("xpath=../..");
    await campoConfig.fill(ALFA_EDICAO.digitado);
    await consultarCnpj(campoConfig, ALFA_EDICAO.canonico, blocoConfig.locator(".animate-spin"));
    R.CNPJ_ALFA_EDICAO_DIGITADO_MANTIDO =
      (await campoConfig.inputValue()) === ALFA_EDICAO.digitado ? "PASS" : "CHECK";
    R.CNPJ_ALFA_EDICAO_SEM_ERRO_DE_FORMATO = (await blocoConfig.getByText(/CNPJ inválido/i).count())
      ? "CHECK"
      : "PASS";
    await page.getByRole("button", { name: "Salvar tudo" }).click();
    await talvezCondicao(
      async () => !(await page.getByRole("button", { name: "Salvar tudo" }).isDisabled()),
      { timeout: 30000, descricao: "gravação das configurações" },
    );
    await esperarRedeOciosa(page, { timeout: 15000 });
    const lidoNaEdicao = await cnpjSalvo();
    R.CNPJ_ALFA_GRAVADO_NA_EDICAO =
      lidoNaEdicao === ALFA_EDICAO.canonico ? "PASS" : "CHECK: " + lidoNaEdicao;
  } catch (e) {
    R.CNPJ_ALFA_ERRO = "CHECK: " + (e && e.message ? e.message.split("\n")[0] : String(e));
  }
} catch (e) {
  // falha antes das verificações (cadastro, /comecar, criação): vira relatório e
  // saída com erro, e a limpeza abaixo roda do mesmo jeito
  R.ROTEIRO_ERRO = "CHECK: " + ocultarSegredos(e && e.message ? e.message.split("\n")[0] : e);
} finally {
  // deixa terminar o que a página ainda mandou (cadastro, criação da loja)
  if (page) await esperarRedeOciosa(page, { timeout: 15000 }).catch(() => {});
  await browser.close().catch(() => {});
  // limpeza da conta e da loja sintéticas desta execução, com sucesso ou falha.
  // Até 4 passadas: depois de cada uma, espera 3 s e confere de novo, para pegar
  // uma gravação que o servidor termine depois de o navegador fechar.
  try {
    const apagadas = { lojas: 0, contas: 0 };
    let sobra = -1;
    for (let passada = 0; passada < 4 && sobra !== 0; passada++) {
      const l = limparSintetica();
      apagadas.lojas += l.lojas;
      apagadas.contas += l.contas;
      await new Promise((r) => setTimeout(r, 3000));
      sobra = restam();
    }
    R.LIMPEZA_SINTETICA =
      sobra !== 0
        ? `CHECK: restam=${sobra} lojas=${apagadas.lojas} contas=${apagadas.contas}`
        : !bancoLocalConfirmado && apagadas.contas === 0
          ? "CHECK: a conta não chegou ao banco local (nada apagado aqui)"
          : `PASS: lojas=${apagadas.lojas} contas=${apagadas.contas}`;
  } catch (e) {
    R.LIMPEZA_SINTETICA =
      "CHECK: " +
      ocultarSegredos(
        String(e && (e.stderr || e.message) ? e.stderr || e.message : e)
          .trim()
          .split("\n")[0],
      );
  }
  // limpeza CONFIRMADA pelo caminho normal: a de emergência não é mais
  // necessária. Sem confirmação, ela fica registrada e roda de novo na saída.
  if (String(R.LIMPEZA_SINTETICA).startsWith("PASS")) removerLimpezaDeEmergencia();
}
imprimirResultado(R, 2);
// sem falso verde: as verificações do CNPJ alfanumérico (TEC-09) e a limpeza fora
// de PASS, ou ausentes, fazem o roteiro sair com erro (as demais seguem como
// relatório, porque o autopreenchimento depende do provedor externo)
const ESPERADAS = [
  "CNPJ_ALFA_DIGITADO_MANTIDO",
  "CNPJ_ALFA_SEM_ERRO_DE_FORMATO",
  "CNPJ_ALFA_GRAVADO_NA_CRIACAO",
  "CNPJ_ALFA_EDICAO_DIGITADO_MANTIDO",
  "CNPJ_ALFA_EDICAO_SEM_ERRO_DE_FORMATO",
  "CNPJ_ALFA_GRAVADO_NA_EDICAO",
];
const naoPassou = [
  ...ESPERADAS.filter((k) => R[k] !== "PASS"),
  ...Object.keys(R).filter(
    (k) => (k.startsWith("CNPJ_ALFA_") && !ESPERADAS.includes(k)) || k === "ROTEIRO_ERRO",
  ),
  ...(String(R.LIMPEZA_SINTETICA).startsWith("PASS") ? [] : ["LIMPEZA_SINTETICA"]),
];
if (naoPassou.length) {
  console.error("[e2e] não passou: " + naoPassou.join(", "));
  process.exitCode = 1;
}
