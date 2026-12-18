// Mede, num celular simulado, o tempo até o primeiro horário CLICÁVEL no
// /agendar, e cronometra as consultas ao banco de cada passo.
//
//   BASE_URL=https://localhost:4431 LIGHTHOUSE_CLI=<caminho do cli/index.js> \
//     node scripts/ci/medir-primeiro-horario.mjs
//
// Opcionais: ROTA, EXECUCOES (padrão 5), SAIDA, CHROME_PATH.
// A lentidão é a mesma do método devtools do Lighthouse mobile, aplicada de
// verdade (rede e CPU). O método simulate não existe para interação.
// Sai com 1 se mais de uma execução não chegar a um horário clicável.
import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";

const base = process.env.BASE_URL;
const cli = process.env.LIGHTHOUSE_CLI;
if (!base || !cli) {
  console.error("BASE_URL e LIGHTHOUSE_CLI são obrigatórias");
  process.exit(2);
}
const rota = process.env.ROTA || "/agendar/espaco-aurora";
const execucoes = Number(process.env.EXECUCOES || 5);
const saida = process.env.SAIDA || "medicao-desempenho";
const LIMITE_MS = Number(process.env.LIMITE_MS || 120_000);
// puppeteer vem junto do Lighthouse instalado fora do projeto
const { default: puppeteer } = await import(
  pathToFileURL(
    join(dirname(cli), "..", "..", "puppeteer-core/lib/esm/puppeteer/puppeteer-core.js"),
  ).href
);

// os mesmos números do Lighthouse mobile com throttling aplicado
const REDE = {
  offline: false,
  latency: 562.5,
  downloadThroughput: (1474.56 * 1024) / 8,
  uploadThroughput: (675 * 1024) / 8,
};
const CPU = 4;

const dormir = (ms) => new Promise((ok) => setTimeout(ok, ms));

const ESPERA_DO_TOQUE_MS = 500;
// escolher o profissional só redesenha a tela: sem consulta, não há como ver a reação antes
const ESPERA_SEM_CONSULTA_MS = 3_000;
// depois do horário vem a etapa de dados (a tela de resumo saiu)
const TITULO_DEPOIS_DO_HORARIO = "Seus dados";
const AVISO_PARCIAL = "Não foi possível carregar todos os horários.";

/**
 * Roda no navegador: em que passo a tela está (data e horário dividem uma tela).
 * Desde 0550acfc a tela de data e horário tem um só h1, e "Escolha o horário" é h2:
 * os títulos das etapas são procurados em h1 e h2 (aqui e nas esperas abaixo).
 */
function passoDaTela() {
  const titulos = [...document.querySelectorAll("main h1, main h2")].map((h) => h.textContent);
  if (titulos.includes("Escolha o horário")) return "horario";
  if (titulos.includes("Escolha a data")) return "data";
  if (titulos.includes("Escolha o profissional")) return "profissional";
  return titulos.includes("Escolha o serviço") ? "servico" : null;
}

function semHorarioNoDia() {
  const texto = document.querySelector("main")?.innerText ?? "";
  return (
    texto.includes("Sem horários livres neste dia.") &&
    ![...document.querySelectorAll("main button")].some((el) =>
      /^\d{1,2}:\d{2}$/.test(el.textContent.trim()),
    )
  );
}

/** Roda no navegador: o alvo do passo atual, só se um toque nele funcionaria. */
function alvoClicavel(passo, indiceDoDia, aviso) {
  const botoes = [...document.querySelectorAll("main button")];
  let alvo = null;
  if (passo === "servico" || passo === "profissional") {
    alvo = document.querySelector("main h1 + div button");
  } else if (passo === "data") {
    const dias = botoes.filter((b) => b.querySelector(".text-lg") && !b.disabled);
    alvo = dias[indiceDoDia] ?? null;
  } else if (passo === "horario") {
    alvo = botoes.find((b) => /^\d{1,2}:\d{2}$/.test(b.textContent.trim())) ?? null;
  }
  if (!alvo || alvo.disabled || alvo.closest("[aria-busy='true'], [inert]")) return null;
  alvo.scrollIntoView({ behavior: "instant", block: "center", inline: "center" });
  const r = alvo.getBoundingClientRect();
  const estilo = getComputedStyle(alvo);
  if (!r.width || !r.height || estilo.visibility === "hidden" || estilo.pointerEvents === "none") {
    return null;
  }
  const noPonto = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
  if (!noPonto || !alvo.contains(noPonto)) return null; // coberto por outra coisa
  return {
    x: r.x + r.width / 2,
    y: r.y + r.height / 2,
    rotulo: alvo.textContent.trim(),
    parcial: document.body.innerText.includes(aviso),
  };
}

async function medirUmaVez(navegador, traco) {
  const contexto = await navegador.createBrowserContext(); // sem cache nem rascunho
  let pagina;
  try {
    pagina = await contexto.newPage();
    await pagina.setViewport({
      width: 412,
      height: 823,
      deviceScaleFactor: 1.75,
      isMobile: true,
      hasTouch: true,
    });
    const cdp = await pagina.createCDPSession();
    await cdp.send("Network.enable");
    await cdp.send("Network.emulateNetworkConditions", REDE);
    await cdp.send("Emulation.setCPUThrottlingRate", { rate: CPU });

    // traço de cada amostra, para achar o gargalo depois sem medir de novo
    await pagina.tracing.start({ path: traco, screenshots: false });
    const inicio = performance.now();
    const agora = () => Math.round(performance.now() - inicio);
    await pagina.goto(base + rota, { waitUntil: "domcontentloaded", timeout: LIMITE_MS });

    const marcos = {};
    let toquesIgnorados = 0;
    let dia = 0;
    let passo = "servico";
    let horarioFunciona = false;
    let horarioParcial = false;
    const tocadoEm = {};
    const consultasAoTocar = {};
    // só a consulta que o toque daquele passo dispara conta como reação
    const consultasDoPasso = { servico: 0, profissional: 0, data: 0 };
    pagina.on("request", (pedido) => {
      if (pedido.url().includes("list_public_booking_professionals")) consultasDoPasso.servico += 1;
      if (pedido.url().includes("/_serverFn/")) consultasDoPasso.data += 1;
    });
    while (agora() < LIMITE_MS) {
      passo = (await pagina.evaluate(passoDaTela).catch(() => null)) ?? passo;
      // um profissional falhou: a amostra fica degradada, mesmo que se troque de dia
      horarioParcial ||= await pagina
        .evaluate((aviso) => document.body.innerText.includes(aviso), AVISO_PARCIAL)
        .catch(() => false);
      const alvo = await pagina.evaluate(alvoClicavel, passo, dia, AVISO_PARCIAL).catch(() => null);
      horarioParcial ||= !!alvo?.parcial;
      if (alvo) {
        if (passo === "horario") marcos.horarioClicavel = agora();
        if (passo === "horario") {
          await pagina.mouse.click(alvo.x, alvo.y);
          horarioFunciona = await pagina
            .waitForFunction(
              (titulo, hora) =>
                [...document.querySelectorAll("main h1, main h2")].some(
                  (h) => h.textContent === titulo,
                ) &&
                new RegExp("(^|\\D)" + hora + "(\\D|$)").test(
                  document.querySelector("main").innerText,
                ),
              { timeout: 15_000, polling: 100 },
              TITULO_DEPOIS_DO_HORARIO,
              alvo.rotulo,
            )
            .then(() => true)
            .catch(() => false);
          break;
        }
        // repetir com a consulta do toque em andamento criaria uma corrida: só toca
        // de novo se, no prazo, o app não mudou de passo nem consultou nada
        const semReacao =
          consultasDoPasso[passo] === consultasAoTocar[passo] &&
          agora() - tocadoEm[passo] >=
            (passo === "profissional" ? ESPERA_SEM_CONSULTA_MS : ESPERA_DO_TOQUE_MS);
        if (!tocadoEm[passo] || semReacao) {
          if (tocadoEm[passo]) toquesIgnorados += 1;
          consultasAoTocar[passo] = consultasDoPasso[passo];
          await pagina.mouse.click(alvo.x, alvo.y);
          tocadoEm[passo] = agora();
          // dias sem horário não mexem nos marcos: "data → horário" cobre a busca toda
          if (!(passo === "data" && dia > 0)) {
            marcos[`${passo}Clicavel`] = tocadoEm[passo];
            marcos[`${passo}Toque`] = tocadoEm[passo];
          }
        }
      } else if (passo === "horario" && (await pagina.evaluate(semHorarioNoDia))) {
        // dia sem horário livre: tenta o próximo
        dia += 1;
        delete tocadoEm.data;
        await pagina.evaluate(() =>
          [...document.querySelectorAll("main button")]
            .find((el) => el.textContent.trim() === "Trocar data")
            ?.click(),
        );
        await pagina.waitForFunction(
          () =>
            ![...document.querySelectorAll("main h1, main h2")].some(
              (h) => h.textContent === "Escolha o horário",
            ),
          { timeout: 15_000, polling: 100 },
        );
        passo = "data";
      }
      await dormir(50);
    }
    const faltou = ["servicoToque", "dataClicavel", "dataToque", "horarioClicavel"].find(
      (m) => marcos[m] === undefined,
    );
    const rotaFinal = new URL(pagina.url()).pathname;
    if (faltou || !horarioFunciona || horarioParcial || rotaFinal !== rota) {
      const tela = await pagina.evaluate(() => document.querySelector("main")?.innerText ?? "");
      const erro = horarioParcial
        ? "disponibilidade carregada só em parte"
        : rotaFinal !== rota
          ? `redirecionou para ${rotaFinal}`
          : !marcos.horarioClicavel
            ? `parou no passo "${passo}"`
            : faltou
              ? `faltou o marco ${faltou}`
              : "o toque no horário não levou ao resumo";
      return { erro, tela: tela.slice(0, 300) };
    }

    const consultas = await pagina.evaluate(() =>
      performance
        .getEntriesByType("resource")
        .filter((e) => /\/rest\/v1\/|\/_serverFn\//.test(e.name))
        .map((e) => {
          const u = new URL(e.name);
          const nome = u.pathname.includes("/_serverFn/")
            ? "funcao-do-servidor"
            : u.pathname.replace("/rest/v1/", "");
          return { nome, inicioMs: Math.round(e.startTime), duracaoMs: Math.round(e.duration) };
        })
        .sort((a, b) => a.inicioMs - b.inicioMs),
    );
    return {
      primeiroHorarioMs: marcos.horarioClicavel,
      servicoClicavelMs: marcos.servicoClicavel,
      servicoAteDataMs: marcos.dataClicavel - marcos.servicoToque,
      dataAteHorarioMs: marcos.horarioClicavel - marcos.dataToque,
      toquesIgnorados,
      diasPulados: dia,
      consultas,
    };
  } finally {
    await pagina?.tracing.stop().catch(() => {});
    await contexto.close();
  }
}

function mediana(valores) {
  const v = [...valores].sort((a, b) => a - b);
  const meio = Math.floor(v.length / 2);
  return v.length % 2 ? v[meio] : (v[meio - 1] + v[meio]) / 2;
}

const navegador = await puppeteer.launch({
  executablePath: process.env.CHROME_PATH || "/usr/bin/google-chrome",
  headless: true,
  acceptInsecureCerts: true,
  args: ["--no-sandbox", "--ignore-certificate-errors"],
});
mkdirSync(saida, { recursive: true });
const resultados = [];
const arquivo = join(saida, "primeiro-horario.json");
const minimoValidas = Math.max(1, execucoes - 1);
const gravar = (valido) =>
  writeFileSync(
    arquivo,
    `${JSON.stringify({ commit: process.env.GITHUB_SHA ?? null, rota, valido, execucoes: resultados }, null, 2)}\n`,
  );
for (let i = 1; i <= execucoes; i++) {
  const r = await medirUmaVez(navegador, join(saida, `traco-agendar-${i}.json`)).catch((e) => ({
    erro: String(e.message).slice(0, 200),
  }));
  resultados.push({ execucao: i, ...r });
  gravar(false); // só vale depois de todas
  console.log(
    `${i}/${execucoes}: ` +
      (r.erro
        ? `FALHOU (${r.erro}) ${JSON.stringify(r.tela ?? "")}`
        : `primeiro horário em ${r.primeiroHorarioMs} ms`),
  );
}
await navegador.close();

const validas = resultados.filter((r) => !r.erro);
const valido = validas.length >= minimoValidas;
gravar(valido);

const med = (nome) =>
  validas.length ? (mediana(validas.map((r) => r[nome])) / 1000).toFixed(2) : "-";
// uma linha por consulta, na ordem em que saem; repetidas ganham número
const porConsulta = new Map();
for (const r of validas) {
  const vezes = {};
  for (const c of r.consultas) {
    vezes[c.nome] = (vezes[c.nome] ?? 0) + 1;
    const chave = `${c.nome} #${vezes[c.nome]}`;
    if (!porConsulta.has(chave)) porConsulta.set(chave, []);
    porConsulta.get(chave).push(c);
  }
}
const tabela = [
  `## Primeiro horário clicável em ${rota} (mediana de ${validas.length}/${execucoes})`,
  "",
  "| Até o serviço clicável (s) | Serviço → data (s) | Data → horário (s) | **Até o horário clicável (s)** |",
  "|---|---|---|---|",
  `| ${med("servicoClicavelMs")} | ${med("servicoAteDataMs")} | ${med("dataAteHorarioMs")} | **${med("primeiroHorarioMs")}** |`,
  "",
  "Consultas feitas pelo navegador, na ordem (início contado da navegação):",
  "",
  "| Consulta | Início (ms) | Duração (ms) |",
  "|---|---|---|",
  ...[...porConsulta]
    .map(([nome, l]) => ({
      nome,
      inicio: mediana(l.map((c) => c.inicioMs)),
      duracao: mediana(l.map((c) => c.duracaoMs)),
    }))
    .sort((a, b) => a.inicio - b.inicio)
    .map((c) => `| ${c.nome} | ${Math.round(c.inicio)} | ${Math.round(c.duracao)} |`),
  "",
  `Toques que não fizeram nada (tela ainda não pronta): ${validas.reduce((n, r) => n + r.toquesIgnorados, 0)}.`,
  "Celular simulado (rede e CPU 4x aplicadas na máquina do GitHub); não é aparelho real.",
  ...(valido ? [] : ["", "**MEDIÇÃO INVÁLIDA: execuções válidas de menos.**"]),
  "",
].join("\n");
console.log(tabela);
if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, tabela);
process.exit(valido ? 0 : 1);
