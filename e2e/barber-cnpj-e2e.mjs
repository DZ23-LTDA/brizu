/**
 * Onboarding Brizu (/comecar) com CNPJ: fuso pré-selecionado, autopreenchimento
 * do endereço pelo CNPJ e criação da loja.
 * Papel: NOVA (conta sem loja). ESCREVE: cria uma loja — a conta deixa de ser
 * "nova" e o roteiro não pode ser repetido com ela sem limpar o banco.
 */
import { randomUUID } from "node:crypto";
import pw from "playwright";
import {
  obterBase,
  credenciais,
  fazerLogin,
  esperarSeletor,
  talvezCondicao,
  talvezUrl,
  talvezTexto,
  esperarCondicao,
  esperarRedeOciosa,
  imprimirResultado,
} from "./_ambiente.mjs";
const { chromium } = pw;
const BASE = obterBase();
const CRED = credenciais("NOVA");
const R = {};
const browser = await chromium.launch({ args: ["--no-sandbox"] });
const page = await (await browser.newContext()).newPage();
await fazerLogin(page, BASE, CRED);
await page.goto(BASE + "/comecar", { waitUntil: "domcontentloaded" });
await page.waitForSelector("#comecar-cnpj", { timeout: 15000 });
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
async function consultarCnpj(campo, canonico, carregando) {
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
}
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
// MANUAL_EDIT_PRESERVED: change nome, then it must stay
// sufixo aleatório por execução: o endereço da página (slug) vem do nome
await page.fill("#comecar-nome", `Barbearia CNPJ QA ${randomUUID().slice(0, 8)}`);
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
async function cnpjSalvo() {
  await page.goto(BASE + "/admin/configuracoes", { waitUntil: "domcontentloaded" });
  // o CNPJ fica na aba de contato
  await page.getByRole("tab", { name: "Contato & Endereço" }).click();
  // o campo só fica editável depois de a leitura dos dados sensíveis voltar
  await esperarCondicao(async () => !(await page.locator(CAMPO_CNPJ).isDisabled()), {
    timeout: 30000,
    descricao: "dados sensíveis da loja carregados",
  });
  return page.inputValue(CAMPO_CNPJ);
}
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
imprimirResultado(R, 2);
await browser.close();
// sem falso verde: as verificações do CNPJ alfanumérico (TEC-09) fora de PASS,
// ou ausentes, fazem o roteiro sair com erro (as demais seguem como relatório,
// porque o autopreenchimento depende do provedor externo)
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
  ...Object.keys(R).filter((k) => k.startsWith("CNPJ_ALFA_") && !ESPERADAS.includes(k)),
];
if (naoPassou.length) {
  console.error("[e2e] não passou: " + naoPassou.join(", "));
  process.exitCode = 1;
}
