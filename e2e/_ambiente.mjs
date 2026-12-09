/**
 * Auxiliar comum dos roteiros E2E (Playwright puro, sem test runner).
 *
 * - BASE vem do ambiente (E2E_BASE), padrão http://localhost:3100.
 * - Trava de produção: qualquer host que não seja local (localhost, 127.0.0.1,
 *   [::1], *.localhost, *.test) exige E2E_CONFIRMA_PRODUCAO=sim.
 * - Credenciais por PAPEL vêm de variáveis de ambiente (<PAPEL>_EMAIL e
 *   <PAPEL>_SENHA). Nunca há valor no código e nenhum valor é impresso.
 * - Esperas por CONDIÇÃO (URL, seletor, texto, rede) no lugar de waitForTimeout.
 */

const PADRAO_BASE = "http://localhost:3100";
const PAPEIS = ["DONA", "NOVA", "ADMIN", "CADASTRO", "MEMBRO"];

/** Valores secretos já lidos; usados só para mascarar mensagens de erro. */
const segredos = new Set();

/** Troca qualquer credencial carregada por <omitido> dentro de um texto. */
export function ocultarSegredos(texto) {
  let s = String(texto ?? "");
  for (const v of segredos) {
    if (!v) continue;
    // Também a forma codificada em URL (ex.: @ -> %40 em query string).
    // E a forma escapada dentro de JSON (aspas, barra invertida, quebra de linha).
    const formas = new Set([v, encodeURIComponent(v), JSON.stringify(v).slice(1, -1)]);
    for (const forma of formas) s = s.split(forma).join("<omitido>");
  }
  // Tokens de sessão que possam aparecer em URL/erro capturado.
  s = s.replace(/((?:access_token|refresh_token|apikey)=)[^&#\s"]+/gi, "$1<omitido>");
  s = s.replace(/(Bearer\s+)[A-Za-z0-9._~+\/-]+=*/g, "$1<omitido>");
  return s;
}

// Erro não tratado (inclusive rejeição de await no topo do módulo): imprime a
// mensagem já mascarada e sai com código 1, em vez do stack padrão do Node,
// que poderia carregar um valor de credencial vindo de uma mensagem do Playwright.
// Antes de sair por esse caminho (ou por SIGINT/SIGTERM), roda os finalizadores
// registrados pelo roteiro (ex.: apagar dado sintético), que não passariam pelo
// `finally` de um encerramento imediato.
const finalizadores = new Set();
function rodarFinalizadores() {
  for (const f of [...finalizadores]) {
    finalizadores.delete(f);
    try {
      f();
    } catch (e) {
      console.error("[e2e] finalizador falhou: " + ocultarSegredos(e && e.message ? e.message : e));
    }
  }
}
let manipuladorInstalado = false;
function instalarManipulador() {
  if (manipuladorInstalado) return;
  manipuladorInstalado = true;
  const sair = (e) => {
    console.error("[e2e] erro: " + ocultarSegredos(e && e.message ? e.message : e));
    rodarFinalizadores();
    process.exit(1);
  };
  process.on("uncaughtException", sair);
  process.on("unhandledRejection", sair);
}
instalarManipulador();
let sinaisInstalados = false;

/**
 * Registra uma limpeza SÍNCRONA que também roda se o processo for encerrado por
 * erro não tratado, SIGINT ou SIGTERM (onde o `finally` do roteiro não roda).
 * Se ainda estiver registrada quando o processo terminar normalmente, roda na
 * saída. Devolve a função que a remove (chame-a só depois de CONFIRMAR a limpeza).
 */
export function aoEncerrar(fn) {
  finalizadores.add(fn);
  if (!sinaisInstalados) {
    sinaisInstalados = true;
    process.on("exit", () => {
      if (!finalizadores.size) return;
      console.error("[e2e] saída com limpeza não confirmada: limpando de novo");
      rodarFinalizadores();
    });
    for (const [sinal, codigo] of [
      ["SIGINT", 130],
      ["SIGTERM", 143],
    ]) {
      process.on(sinal, () => {
        console.error(`[e2e] ${sinal}: limpando antes de sair`);
        rodarFinalizadores();
        process.exit(codigo);
      });
    }
  }
  return () => finalizadores.delete(fn);
}

/**
 * Registra um valor gerado pelo próprio roteiro (ex.: senha de conta sintética)
 * para ser mascarado como as credenciais lidas do ambiente.
 */
export function registrarSegredo(valor) {
  if (valor) segredos.add(String(valor));
}

function hostLocal(hostname) {
  const h = String(hostname || "").toLowerCase();
  return (
    h === "localhost" ||
    h === "127.0.0.1" ||
    h === "[::1]" ||
    h === "::1" ||
    h.endsWith(".localhost") ||
    h.endsWith(".test")
  );
}

/**
 * Lê a URL base de uma variável de ambiente.
 * @param {object} [o]
 * @param {string} [o.variavel="E2E_BASE"] nome da variável
 * @param {boolean} [o.semPadrao=false] true = a variável é obrigatória (sem padrão local)
 * @param {string} [o.motivo] texto extra para a mensagem de variável ausente
 */
export function obterBase({ variavel = "E2E_BASE", semPadrao = false, motivo = "" } = {}) {
  const bruto = (process.env[variavel] || "").trim();
  if (!bruto && semPadrao) {
    throw new Error(
      `Variável ${variavel} não definida.` + (motivo ? " " + motivo : "") + " Veja e2e/README.md.",
    );
  }
  const valor = bruto || PADRAO_BASE;
  let url;
  try {
    url = new URL(valor);
  } catch {
    throw new Error(`${variavel} não é uma URL válida.`);
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new Error(`${variavel} precisa usar http ou https.`);
  }
  if (url.username || url.password) {
    throw new Error(`${variavel} não pode conter usuário ou senha na URL.`);
  }
  if (url.pathname.replace(/\/+$/, "") !== "" || url.search || url.hash) {
    // Os roteiros montam BASE + "/login" etc.; um subcaminho seria descartado
    // em silêncio e o teste rodaria fora do app.
    throw new Error(`${variavel} deve ser só a origem (esquema://host[:porta]), sem caminho.`);
  }
  if (!hostLocal(url.hostname)) {
    // Dupla confirmação, específica do alvo: a flag global sozinha não libera.
    // E2E_CONFIRMA_HOST precisa ser exatamente o host[:porta] apontado, para que
    // uma variável esquecida no shell/CI não libere um host diferente.
    const confirmado =
      process.env.E2E_CONFIRMA_PRODUCAO === "sim" &&
      (process.env.E2E_CONFIRMA_HOST || "").trim().toLowerCase() === url.host.toLowerCase();
    if (!confirmado) {
      throw new Error(
        `TRAVA DE PRODUÇÃO: ${variavel} aponta para "${url.host}", que não é um host local ` +
          "(localhost, 127.0.0.1, [::1], *.localhost, *.test). Estes roteiros escrevem dados. " +
          `Para rodar mesmo assim defina E2E_CONFIRMA_PRODUCAO=sim E E2E_CONFIRMA_HOST=${url.host}.`,
      );
    }
  }
  return url.origin;
}

/**
 * Credenciais de um papel, lidas de <prefixo><PAPEL>_EMAIL e <prefixo><PAPEL>_SENHA.
 * O objeto devolvido não expõe os valores em JSON.stringify nem em console.log.
 */
export function credenciais(papel, { prefixo = "" } = {}) {
  const p = String(papel || "").toUpperCase();
  if (!PAPEIS.includes(p)) {
    throw new Error(`Papel desconhecido: ${papel}. Papéis válidos: ${PAPEIS.join(", ")}.`);
  }
  const nomeEmail = `${prefixo}${p}_EMAIL`;
  const nomeSenha = `${prefixo}${p}_SENHA`;
  const faltando = [nomeEmail, nomeSenha].filter((n) => !process.env[n]);
  if (faltando.length) {
    throw new Error(
      `Credencial ausente para o papel ${p}: defina ${faltando.join(" e ")} no ambiente ` +
        "(o valor nunca é impresso). Veja e2e/README.md.",
    );
  }
  const email = process.env[nomeEmail];
  const senha = process.env[nomeSenha];
  segredos.add(email);
  segredos.add(senha);
  const resumo = { papel: p, email: "<omitido>", senha: "<omitido>" };
  const cred = { papel: p };
  Object.defineProperty(cred, "email", { value: email, enumerable: false });
  Object.defineProperty(cred, "senha", { value: senha, enumerable: false });
  Object.defineProperty(cred, "toJSON", { value: () => resumo, enumerable: false });
  Object.defineProperty(cred, Symbol.for("nodejs.util.inspect.custom"), {
    value: () => `Credenciais(${p}, <omitido>)`,
    enumerable: false,
  });
  return cred;
}

/**
 * Imprime o relatório final do roteiro com qualquer credencial mascarada
 * (inclui consoleErrors, URLs de falha e mensagens capturadas).
 */
export function imprimirResultado(r, espacos = 2) {
  // Mascara cada string ANTES de serializar: mascarar o JSON pronto poderia
  // casar aspas/barras estruturais quando a senha contém esses caracteres.
  const limpar = (v) =>
    typeof v === "string"
      ? ocultarSegredos(v)
      : Array.isArray(v)
        ? v.map(limpar)
        : v && typeof v === "object"
          ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, limpar(x)]))
          : v;
  console.log(JSON.stringify(limpar(r), null, espacos));
}

// ---------------------------------------------------------------------------
// Esperas por condição
// ---------------------------------------------------------------------------

/**
 * Erro de HARNESS (seletor inválido, regex quebrada, elemento que não é input):
 * as esperas tolerantes relançam esses, para não virarem "timeout" silencioso.
 * Timeouts e contexto destruído por navegação seguem tolerados.
 */
function ehErroDeHarness(e) {
  return /SyntaxError|not a valid selector|Unexpected token|Unknown engine|Invalid regular expression/i.test(
    String(e && e.message ? e.message : e),
  );
}

/** Espera a URL casar com string/regex/predicado. Lança no timeout. */
export async function esperarUrl(page, alvo, { timeout = 20000 } = {}) {
  await page.waitForURL(alvo, { timeout, waitUntil: "commit" });
}

/** Igual a esperarUrl, mas devolve false no timeout em vez de lançar. */
export async function talvezUrl(page, alvo, { timeout = 20000 } = {}) {
  try {
    await esperarUrl(page, alvo, { timeout });
    return true;
  } catch (e) {
    if (ehErroDeHarness(e)) throw e;
    return false;
  }
}

/** Espera um seletor ficar no estado pedido (padrão: visível). Lança no timeout. */
export async function esperarSeletor(page, seletor, { estado = "visible", timeout = 20000 } = {}) {
  await page.locator(seletor).first().waitFor({ state: estado, timeout });
}

/**
 * Espera o texto visível da página (document.body.innerText) casar com a regex.
 * Lança no timeout.
 */
export async function esperarTexto(page, regex, { timeout = 20000 } = {}) {
  const rx = regex instanceof RegExp ? regex : new RegExp(String(regex), "i");
  await page.waitForFunction(
    ([fonte, flags]) => new RegExp(fonte, flags).test(document.body?.innerText || ""),
    [rx.source, rx.flags],
    { timeout, polling: 200 },
  );
}

/** Igual a esperarTexto, mas devolve false no timeout (a verificação real vem depois). */
export async function talvezTexto(page, regex, { timeout = 20000 } = {}) {
  try {
    await esperarTexto(page, regex, { timeout });
    return true;
  } catch (e) {
    if (ehErroDeHarness(e)) throw e;
    return false;
  }
}

/**
 * Espera a rede ficar ociosa (sem requisições por 500 ms). Devolve false no
 * timeout: uma tela com polling contínuo nunca fica ociosa, e isso não é falha
 * do roteiro — a verificação real vem depois.
 */
export async function esperarRedeOciosa(page, { timeout = 15000 } = {}) {
  try {
    await page.waitForLoadState("networkidle", { timeout });
    return true;
  } catch (e) {
    if (ehErroDeHarness(e)) throw e;
    return false;
  }
}

/**
 * Dispara `acao` (ex.: clique em salvar) e espera a resposta de uma escrita
 * (POST/PATCH/PUT/DELETE) do app ou do Supabase — o sinal real de que o envio
 * aconteceu. Depois espera a rede assentar. Devolve o STATUS HTTP da primeira
 * escrita de negócio (0 = nenhuma respondeu no prazo). Status >= 400 é erro do
 * backend e não deve ser lido como salvamento concluído; a verificação real do
 * roteiro decide.
 */
export async function talvezEnvio(page, base, acao, { timeout = 20000 } = {}) {
  const resposta = page
    .waitForResponse(
      (r) =>
        /^(POST|PATCH|PUT|DELETE)$/.test(r.request().method()) &&
        // Só escrita de NEGÓCIO: PostgREST, Edge Functions ou função de servidor /
        // API do próprio app. Auth (refresh de token), telemetria e afins não contam.
        (/\/(rest|functions)\/v1\//.test(r.url()) ||
          r.url().startsWith(base + "/_serverFn") ||
          r.url().startsWith(base + "/api/")),
      { timeout },
    )
    .then((r) => r.status())
    .catch(() => 0);
  await acao();
  const status = await resposta;
  await esperarRedeOciosa(page, { timeout: 10000 });
  return status;
}

/** Polling genérico: espera fn() (sync ou async) devolver valor verdadeiro. */
export async function esperarCondicao(
  fn,
  { timeout = 20000, intervalo = 200, descricao = "condição" } = {},
) {
  const limite = Date.now() + timeout;
  let ultimoErro;
  for (;;) {
    try {
      const v = await fn();
      if (v) return v;
    } catch (e) {
      // Erro estrutural (seletor/regex inválidos etc.) não é "ainda não": relança já.
      if (ehErroDeHarness(e)) throw e;
      ultimoErro = e;
    }
    if (Date.now() >= limite) {
      throw new Error(
        `Tempo esgotado esperando ${descricao}` +
          (ultimoErro ? ": " + ocultarSegredos(ultimoErro.message || ultimoErro) : ""),
      );
    }
    await new Promise((r) => setTimeout(r, intervalo));
  }
}

/**
 * Igual a esperarCondicao, mas devolve false no timeout. Erro de harness
 * (seletor/regex inválidos) continua sendo lançado.
 */
export async function talvezCondicao(fn, opcoes = {}) {
  try {
    await esperarCondicao(fn, opcoes);
    return true;
  } catch (e) {
    if (ehErroDeHarness(e)) throw e;
    return false;
  }
}

/** Espera o valor de um input ficar não vazio (ou igual a `valor`). Devolve false no timeout. */
export async function talvezValor(page, seletor, { valor, timeout = 15000 } = {}) {
  try {
    await esperarCondicao(
      async () => {
        const v = await page.inputValue(seletor, { timeout: 1000 });
        return valor === undefined ? v.trim() !== "" : v === valor;
      },
      { timeout, descricao: "valor em " + seletor },
    );
    return true;
  } catch (e) {
    if (ehErroDeHarness(e)) throw e;
    return false;
  }
}

/** Texto visível atual da página. */
export function textoDaPagina(page) {
  return page.evaluate(() => document.body?.innerText || "");
}

// ---------------------------------------------------------------------------
// Login
// ---------------------------------------------------------------------------

/**
 * Faz login pela tela /login e espera sair dela.
 * Seletores aceitam o Brizu (input[type=email]) e o Beleza (#login-email).
 * Erros são relançados com qualquer credencial mascarada.
 */
export async function fazerLogin(
  page,
  base,
  cred,
  {
    seletorEmail = "#login-email, input[type=email]",
    seletorSenha = "#login-password, input[type=password]",
    botao = /^entrar$|entrar no sistema|acessar/i,
    // 45 s: o Supabase local às vezes leva mais de 30 s no primeiro login.
    timeout = 45000,
    // Contexto a escolher se a conta cair em /escolher-contexto (Brizu).
    // null = não escolher.
    contexto = /\(Dono\)/i,
  } = {},
) {
  try {
    await page.goto(base + "/login", { waitUntil: "domcontentloaded" });
    await esperarSeletor(page, seletorEmail, { timeout });
    await page.locator(seletorEmail).first().fill(cred.email);
    await page.locator(seletorSenha).first().fill(cred.senha);
    // Preferência: o submit do próprio formulário de login (evita clicar num
    // "Entrar" do cabeçalho público). Sem formulário, cai no botão pelo nome.
    const submit = page
      .locator("form")
      .filter({ has: page.locator(seletorEmail) })
      .locator("button[type=submit]")
      .first();
    if (await submit.count()) await submit.click();
    else await page.getByRole("button", { name: botao }).first().click();
    // Login concluído = a URL deixa de ser /login.
    await esperarUrl(page, (u) => !/\/login\/?$/.test(u.pathname), { timeout });
    await esperarRedeOciosa(page, { timeout: 10000 });
    if (contexto) await escolherContexto(page, contexto);
  } catch (e) {
    throw new Error("login falhou: " + ocultarSegredos(e && e.message ? e.message : e));
  }
}

/**
 * Brizu: conta com mais de um contexto (ex.: dona e cliente do mesmo salão)
 * cai em /escolher-contexto e TODA rota /admin volta para lá até escolher.
 * Com um contexto só, a própria tela redireciona sozinha. Aqui: espera a tela
 * sair sozinha OU o cartão do contexto pedido aparecer, clica e espera sair.
 * Sem cartão nem redirecionamento (ex.: conta sem loja), não faz nada — a
 * verificação do roteiro decide.
 */
export async function escolherContexto(page, contexto, { timeout = 20000 } = {}) {
  const fora = () => !/\/escolher-contexto\/?$/.test(new URL(page.url()).pathname);
  if (fora()) return;
  const cartao = page.getByRole("button", { name: contexto }).first();
  const achou = await esperarCondicao(async () => fora() || (await cartao.count()) > 0, {
    timeout,
    descricao: "tela de escolha de contexto",
  }).catch(() => false);
  if (!achou || fora()) return;
  // A tela pode redirecionar sozinha entre achar o cartão e clicar: clique com
  // timeout curto e, se falhar, só aceita se a URL já saiu da escolha.
  try {
    await cartao.click({ timeout: 5000 });
  } catch (e) {
    if (!fora()) throw e;
    return;
  }
  await esperarUrl(page, (u) => !/\/escolher-contexto\/?$/.test(u.pathname), { timeout });
  await esperarRedeOciosa(page, { timeout: 10000 });
}
