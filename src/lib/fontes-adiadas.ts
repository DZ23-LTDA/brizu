/**
 * Fontes da marca fora do caminho até a hidratação, só no /agendar.
 *
 * No /agendar (a tela de conversão, meta de 4 s até o primeiro horário), a
 * Inter e a Sora (80 KB) disputavam a banda com o JavaScript que hidrata a
 * página; no celular com rede lenta, bloqueá-las adiantou o serviço clicável
 * em ~225 ms. Lá, o texto pinta nas reservas métricas ("Inter Fallback" e
 * "Sora Fallback", styles.css), e as fontes da marca entram depois da
 * hidratação, sem pulo de layout (o e2e fontes-reserva confere isso).
 *
 * Como funciona:
 * - o script inline do <head> (SCRIPT_FONTES_ADIADAS) marca <html
 *   data-fontes="adiadas"> antes da primeira pintura, e o CSS troca as pilhas
 *   pelas reservas enquanto a marca estiver lá; o head da raiz tira o preload
 *   das duas fontes nessa rota;
 * - na segunda visita (as fontes carregaram há menos de 7 dias e devem estar
 *   no cache), o script não marca nada: elas entram direto, sem esperar a
 *   hidratação; passados 7 dias (o Safari limpa o cache de site pouco usado), a
 *   visita volta a adiar; sem armazenamento (navegação privada), adia sempre;
 * - com economia de dados (Save-Data), a marca fica e as fontes nunca são
 *   baixadas: as reservas bastam;
 * - depois de hidratar, carregarFontesAdiadas baixa as duas, tira a marca de
 *   uma vez e lembra quando carregou (no /agendar a troca não vai em partes:
 *   trocaEmPartes). Quem chama é a própria página do /agendar, no efeito
 *   que roda depois de a subárvore dela hidratar (com a lista de serviços já com o
 *   clique do React): o efeito da raiz rodava antes de a rota hidratar e as fontes
 *   disputavam a banda com a hidratação. Se a página não montar (erro da rota),
 *   a raiz tem um caminho de reserva (agendarReservaDasFontes): depois do load da
 *   janela e de RESERVA_DAS_FONTES_MS, carrega do mesmo jeito; as fontes nunca
 *   ficam sem carregar;
 * - fora do /agendar a marca nunca fica (soltarFontesForaDaRota): quem sai do
 *   /agendar sem as fontes (economia de dados, rede falhando) volta a ver a
 *   marca nas outras páginas.
 * Nas outras páginas públicas (o /planos incluído) nada disso vale: lá o
 * preload continua, porque a primeira impressão da marca pesa mais; a home e as
 * funcionalidades adiam só no celular (PAGINAS_COM_FONTES_ADIADAS_NO_CELULAR).
 *
 * Medido, não mexer sem medir de novo (dimensão 5, 21/12): tirar o preload da
 * Inter nas páginas públicas e deixar só o da Sora (fatia F2, 78d8df5f) não
 * melhorou o LCP de nenhuma página e piorou a primeira pintura. No
 * medir-desempenho (Lighthouse 12.8.2, 5 rodadas; runs 50783424532 e
 * 50783423358), o FCP do modo simulate foi de 2,23 para 2,42 s na home, de 2,25
 * para 2,43 s no /planos e de 2,23 para 2,28 s no /funcionalidades, com o LCP
 * igual. A fatia saiu da cadeia; o preload das duas fontes ficou como estava.
 */

import { arvoreDoDocumento, particionarBlocos } from "./blocos-da-troca";

export const ATRIBUTO_FONTES = "data-fontes";
export const VALOR_ADIADAS = "adiadas";
/**
 * A troca em partes (E4c, fatia 3): cada família sai da reserva numa tarefa
 * própria, para a recalculagem de estilo e layout da página não cair numa
 * tarefa longa só. O valor diz quem ainda está na reserva: "adiadas-inter" (a
 * Sora já entrou) e "adiadas-sora" (a Inter entrou e a Sora falhou). Se uma
 * família não carregar, o atributo fica no estado dela e a reserva métrica
 * segura o layout, sem pulo; a rede de segurança do script do <head>
 * (SALVAGUARDA_DAS_FONTES_MS) depois devolve a fonte ao CSS, que tenta de novo.
 */
export const VALOR_SO_INTER = "adiadas-inter";
export const VALOR_SO_SORA = "adiadas-sora";
/**
 * A Inter entra por blocos (E4d): trocá-la de uma vez (tirar a marca do <html>)
 * recalculava estilo e layout de todo elemento que herda a fonte do body, numa
 * tarefa longa de 84 a 128 ms com a CPU 4x (e2e fontes-adiadas, linha
 * [fontes-tarefas-longas], run 51247747789). Agora cada bloco da página
 * (src/lib/blocos-da-troca.ts) recebe este atributo numa tarefa própria, a
 * primeira tela antes, e o CSS dá a Inter a ele; quando a marca sai, só muda o
 * que ficou fora de todo bloco. Depois, o atributo sai de cada bloco, também um
 * por tarefa: a troca termina sem deixar rastro no DOM.
 */
export const ATRIBUTO_BLOCO_PRONTO = "data-fonte-pronta";
/**
 * Teto de passos da troca por blocos: numa página que não para de crescer
 * (lista que carrega mais itens), a troca não segue para sempre; o que faltar
 * entra quando a marca sai.
 */
export const PASSOS_DA_TROCA = 40;
/** Quando as fontes carregaram neste aparelho (ms desde 1970): estão no cache do navegador. */
export const CHAVE_FONTES_NO_CACHE = "brizu-fontes-no-cache";
/** Por quanto tempo a carga anterior vale como "no cache": o Safari limpa o de site pouco usado em 7 dias. */
export const VALIDADE_DO_CACHE_MS = 7 * 24 * 60 * 60 * 1000;
const PREFIXO_DA_ROTA = "/agendar/";

/**
 * Experimento E4a (dimensão 5): nas páginas públicas de marca, só no celular,
 * as fontes também ficam para depois da hidratação. O LCP da home no simulate é
 * o texto do h1 (= a primeira pintura), e as fontes em preload entram no caminho
 * dela. Em tela larga o preload continua (media no link). As fontes entram pela
 * mesma reserva do /agendar (depois do load, de RESERVA_DAS_FONTES_MS e do ocioso,
 * com teto): carregadas logo depois do load (E4a, run 51134125766), subiram o TBT
 * da home e do /planos no devtools.
 */
export const PAGINAS_COM_FONTES_ADIADAS_NO_CELULAR: readonly string[] = ["/", "/funcionalidades"];
/*
 * O /planos saiu da lista (A/B do run 51295782715, 36d507e5 -> 40d3ad79, 5 de 5
 * rodadas): lá o LCP é a foto do hero e, sem o preload, a primeira pintura
 * (só o texto, na reserva) se separou dela, 60 a 70 ms antes. O FCP do simulate
 * piorou nas 5 rodadas (2,09 -> 2,28 s, faixas sem sobreposição) e o TBT do
 * devtools subiu (297 -> 362 ms): com a primeira pintura uns 100 ms antes, a
 * tarefa da hidratação (~800-1000 ms) passou a cair dentro da janela do TBT
 * (as rodadas com FCP perto de 1000 ms ficaram em 311-320 ms, como a base), e
 * as trocas da reserva (~7,2 e ~8,7 s) somaram de 5 a 32 ms. Voltou a ser como
 * na base: preload das duas fontes e nenhuma marca, em qualquer tela.
 */
/** A mesma media dos <source> de celular das páginas públicas. */
export const MEDIA_CELULAR = "(max-width: 767px)";
export const MEDIA_TELA_LARGA = "(min-width: 768px)";

/** As fontes da marca ficam fora do caminho até a hidratação nesta rota, em qualquer tela? */
export function rotaComFontesAdiadas(caminho: string): boolean {
  return caminho.startsWith(PREFIXO_DA_ROTA);
}

/** Página pública em que as fontes ficam para depois da hidratação só no celular. */
export function paginaComFontesAdiadasNoCelular(caminho: string): boolean {
  const normalizado = caminho.length > 1 ? caminho.replace(/\/+$/, "") : caminho;
  return PAGINAS_COM_FONTES_ADIADAS_NO_CELULAR.includes(normalizado);
}

/**
 * Rede de segurança do script do <head>: se o JavaScript do app não chegar (rede
 * caindo, bloqueador, erro de hidratação), ninguém tiraria a marca e a página
 * ficaria nas reservas para sempre. Este tempo depois do load da janela, se a
 * marca ainda estiver lá (inteira, ou num estado do meio porque uma família
 * falhou e ninguém tentou de novo), o próprio script a tira e as fontes entram
 * pelo CSS, que tenta baixá-las outra vez; se falharem de novo, a pilha cai na
 * mesma reserva métrica, sem pulo. Longe da reserva (load + 4 s + o ocioso),
 * para não disputar com ela; com economia de dados, não vale.
 */
export const SALVAGUARDA_DAS_FONTES_MS = 30_000;

/** Script inline do <head>: marca o documento antes da primeira pintura. */
export const SCRIPT_FONTES_ADIADAS = `(function(){try{var p=location.pathname;if(p.length>1)p=p.replace(/\\/+$/,"");var agendar=location.pathname.indexOf(${JSON.stringify(
  PREFIXO_DA_ROTA,
)})===0;var celular=${JSON.stringify(PAGINAS_COM_FONTES_ADIADAS_NO_CELULAR)}.indexOf(p)>=0&&!!window.matchMedia&&matchMedia(${JSON.stringify(
  MEDIA_CELULAR,
)}).matches;if(!agendar&&!celular)return;var c=navigator.connection,poupa=!!(c&&c.saveData),noCache=false;try{var t=Number(localStorage.getItem(${JSON.stringify(
  CHAVE_FONTES_NO_CACHE,
)}));var idade=Date.now()-t;noCache=t>0&&idade>=0&&idade<${VALIDADE_DO_CACHE_MS};}catch(e){}if(!poupa&&noCache)return;document.documentElement.setAttribute(${JSON.stringify(
  ATRIBUTO_FONTES,
)},${JSON.stringify(VALOR_ADIADAS)});if(!poupa)window.addEventListener("load",function(){window.setTimeout(function(){var r=document.documentElement;if((r.getAttribute(${JSON.stringify(
  ATRIBUTO_FONTES,
)})||"").indexOf(${JSON.stringify(VALOR_ADIADAS)})===0)r.removeAttribute(${JSON.stringify(ATRIBUTO_FONTES)});},${SALVAGUARDA_DAS_FONTES_MS});});}catch(e){}})();`;

type Familia = "sora" | "inter";
/** A face de cada fonte da marca: um arquivo variável por família. */
const FACE: Record<Familia, string> = { sora: '700 1em "Sora"', inter: '400 1em "Inter"' };
/**
 * A Sora troca primeiro: ela só está nos títulos (h1–h4 e font-display), uma
 * troca pequena; a Inter, o corpo da página inteira, vem depois.
 */
const ORDEM_DA_TROCA: readonly Familia[] = ["sora", "inter"];

/** Quem está na reserva em cada valor do atributo (vazio: nada adiado). */
function familiasNaReserva(valor: string | null): Familia[] {
  if (valor === VALOR_ADIADAS) return ["sora", "inter"];
  if (valor === VALOR_SO_INTER) return ["inter"];
  if (valor === VALOR_SO_SORA) return ["sora"];
  return [];
}

function valorDoAtributo(naReserva: readonly Familia[]): string | null {
  const sora = naReserva.includes("sora");
  const inter = naReserva.includes("inter");
  if (sora && inter) return VALOR_ADIADAS;
  if (inter) return VALOR_SO_INTER;
  if (sora) return VALOR_SO_SORA;
  return null;
}

/** Alguma fonte da marca ainda está na reserva neste documento? */
export function fontesNaReserva(raiz: Pick<Element, "getAttribute">): boolean {
  return familiasNaReserva(raiz.getAttribute(ATRIBUTO_FONTES)).length > 0;
}

export type ResultadoDasFontes = "sem-adiamento" | "economia-de-dados" | "carregou" | "falhou";

/**
 * Teto de cada espera entre trocas: o atraso pedido ao setTimeout que corre ao
 * lado do quadro e do ocioso, porque aba em segundo plano não pinta nem fica
 * ociosa. Não é um limite de tempo de relógio: lá o próprio setTimeout é
 * estrangulado pelo navegador (no Chrome, até um disparo por minuto), então o
 * estado do meio pode durar mais; quando a aba volta, quadro e timers voltam a
 * correr e a troca termina. O layout não sofre: a reserva métrica segue valendo.
 */
export const TETO_DA_TROCA_MS = 1_000;

interface JanelaDaTroca {
  /** altura da janela: decide quais blocos estão na primeira tela */
  innerHeight?: number;
  requestAnimationFrame: (fn: () => void) => number;
  cancelAnimationFrame?: (id: number) => void;
  setTimeout: (fn: () => void, ms: number) => ReturnType<typeof setTimeout>;
  clearTimeout: (id: ReturnType<typeof setTimeout>) => void;
  /** ausente no Safari antigo: lá a troca vai na próxima tarefa */
  requestIdleCallback?: (fn: () => void, opcoes: { timeout: number }) => number;
  cancelIdleCallback?: (id: number) => void;
}

interface Ambiente {
  documento: Document;
  janela: JanelaDaTroca;
  conexao?: { saveData?: boolean } | undefined;
  /** false: a troca vai de uma vez (o /agendar, trocaEmPartes); ausente, em partes */
  emPartes?: boolean;
  armazenamento?: Pick<Storage, "setItem"> | undefined;
}

/**
 * Resolve no primeiro que vier: o passo pedido ou o teto. O passo devolve como
 * se cancelar, e quem chegar primeiro cancela o outro.
 */
function comTeto(
  janela: JanelaDaTroca,
  iniciar: (pronto: () => void) => () => void,
): Promise<void> {
  return new Promise((resolve) => {
    let feito = false;
    const passo: { cancelar?: () => void } = {};
    const pronto = () => {
      if (feito) return;
      feito = true;
      janela.clearTimeout(teto);
      passo.cancelar?.();
      resolve();
    };
    const teto = janela.setTimeout(pronto, TETO_DA_TROCA_MS);
    passo.cancelar = iniciar(pronto);
  });
}

/** O navegador ocioso (a troca fora do trabalho da página), com teto. */
function ocioso(janela: JanelaDaTroca): Promise<void> {
  return comTeto(janela, (pronto) => {
    if (janela.requestIdleCallback) {
      const id = janela.requestIdleCallback(pronto, { timeout: TETO_DA_TROCA_MS });
      return () => janela.cancelIdleCallback?.(id);
    }
    const id = janela.setTimeout(pronto, 0);
    return () => janela.clearTimeout(id);
  });
}

/**
 * O próximo quadro, com teto: o requestAnimationFrame roda antes da pintura
 * dele, e o ocioso que vem depois cai depois dela, então a troca anterior já
 * foi desenhada numa tarefa à parte.
 */
function proximoQuadro(janela: JanelaDaTroca): Promise<void> {
  return comTeto(janela, (pronto) => {
    const id = janela.requestAnimationFrame(pronto);
    return () => janela.cancelAnimationFrame?.(id);
  });
}

function ambienteDoNavegador(): Ambiente {
  let armazenamento: Ambiente["armazenamento"];
  try {
    armazenamento = window.localStorage;
  } catch {
    armazenamento = undefined; // navegação privada que bloqueia o armazenamento
  }
  return {
    documento: document,
    janela: window,
    conexao: (navigator as Navigator & { connection?: { saveData?: boolean } }).connection,
    armazenamento,
    emPartes: trocaEmPartes(window.location.pathname),
  };
}

/**
 * A troca em partes (a Sora, depois a Inter por blocos) vale nesta página? No
 * /agendar, não: lá a troca não deu tarefa longa nem com a CPU 4x (e2e
 * fontes-adiadas, linha [fontes-tarefas-longas], run 51288307879: maior 0) e o
 * A/B não mostrou ganho (run 51295782715: TBT do devtools 64 -> 69 ms, primeiro
 * horário clicável 4,19 -> 4,18 s). A troca de uma vez é a de antes da E4c: as
 * duas carregam e a marca sai num passo só.
 */
export function trocaEmPartes(caminho: string): boolean {
  return !rotaComFontesAdiadas(caminho);
}

/** Uma carga em curso por documento: a página e a reserva não baixam duas vezes. */
const cargasEmCurso = new WeakMap<Document, Promise<ResultadoDasFontes>>();

/**
 * Chamada depois da hidratação. Baixa as fontes que estão na reserva e as troca
 * uma de cada vez (a Sora, depois a Inter), cada troca num ocioso próprio e com
 * um quadro entre as duas, quando a marca estiver lá e a pessoa não pedir
 * economia de dados. Se uma falhar, ela segue na reserva e a outra entra.
 * Chamadas ao mesmo tempo dividem a mesma carga; terminada (ou falhada), uma nova
 * chamada tenta de novo só o que faltou.
 */
export function carregarFontesAdiadas(
  ambiente: Ambiente = ambienteDoNavegador(),
): Promise<ResultadoDasFontes> {
  const emCurso = cargasEmCurso.get(ambiente.documento);
  if (emCurso) return emCurso;
  const carga = carregar(ambiente).finally(() => cargasEmCurso.delete(ambiente.documento));
  cargasEmCurso.set(ambiente.documento, carga);
  return carga;
}

async function baixar(documento: Document, familia: Familia): Promise<boolean> {
  try {
    const lista = await documento.fonts.load(FACE[familia]);
    return lista.some((face) => face.status === "loaded");
  } catch {
    return false;
  }
}

async function carregar(ambiente: Ambiente): Promise<ResultadoDasFontes> {
  const raiz = ambiente.documento.documentElement;
  const faltam = familiasNaReserva(raiz.getAttribute(ATRIBUTO_FONTES));
  if (faltam.length === 0) return "sem-adiamento";
  if (ambiente.conexao?.saveData) return "economia-de-dados";
  if (ambiente.emPartes === false) return trocarDeUmaVez(ambiente, faltam);
  // as duas baixam juntas (é rede); só a troca, que custa layout, vai em partes
  const cargas = new Map(
    ORDEM_DA_TROCA.filter((f) => faltam.includes(f)).map((f) => [f, baixar(ambiente.documento, f)]),
  );
  const passo = { trocou: false };
  // cada passo num ocioso próprio, com um quadro entre um passo e o seguinte
  const esperarAVez = async () => {
    if (passo.trocou) await proximoQuadro(ambiente.janela);
    await ocioso(ambiente.janela);
    passo.trocou = true;
  };
  // os blocos de cada passo, na ordem: a limpeza tira um passo por vez
  const marcados: Element[][] = [];
  try {
    return await trocar(ambiente, cargas, esperarAVez, marcados);
  } finally {
    // a limpeza segue sozinha, sem segurar o resultado (a carga termina quando
    // a marca sai, e o cache já foi gravado)
    void limparBlocos(marcados, esperarAVez);
  }
}

/**
 * Tira o atributo dos blocos, um passo da troca por vez (no máximo
 * PASSOS_DA_TROCA), como entraram. Quando chega aqui, a Inter já saiu da
 * reserva (ou a marca saiu por fora): sem a marca a regra do atributo não vale,
 * e tirá-lo não muda a fonte de nada.
 */
async function limparBlocos(
  marcados: readonly (readonly Element[])[],
  esperarAVez: () => Promise<void>,
) {
  for (const passo of marcados) {
    await esperarAVez();
    for (const bloco of passo) bloco.removeAttribute(ATRIBUTO_BLOCO_PRONTO);
  }
}

/** A partição da troca guardada entre passos, com os candidatos de quando foi feita. */
interface PlanoDaTroca {
  candidatos: readonly Element[];
  passos: Element[][];
}

/**
 * O próximo passo da troca. A partição (contar e medir os blocos) é feita uma
 * vez e reaproveitada; a cada passo só os candidatos são relidos do DOM de
 * agora, e se mudaram (navegação no cliente, o React trocou o nó, conteúdo que
 * chegou depois) ou um bloco do passo saiu do documento, a partição é refeita:
 * quem já foi marcado (e o que está dentro dele) não volta, e o que entrou
 * entra.
 */
function proximoPassoDaTroca(
  ambiente: Ambiente,
  marcados: readonly (readonly Element[])[],
  plano: { atual: PlanoDaTroca | null },
): Element[] {
  const arvore = arvoreDoDocumento(ambiente.documento);
  if (!arvore) return [];
  const candidatos = arvore.candidatos();
  const guardado = plano.atual;
  const mesmos =
    guardado !== null &&
    guardado.candidatos.length === candidatos.length &&
    guardado.candidatos.every((no, i) => no === candidatos[i]);
  const seguinte = mesmos ? guardado.passos[0] : undefined;
  if (seguinte && seguinte.every((bloco) => bloco.isConnected !== false)) {
    guardado!.passos.shift();
    return seguinte;
  }
  const passos = particionarBlocos(
    { ...arvore, candidatos: () => candidatos },
    ambiente.janela.innerHeight ?? 0,
    marcados.flat(),
  );
  plano.atual = { candidatos, passos: passos.slice(1) };
  return passos[0] ?? [];
}

async function trocar(
  ambiente: Ambiente,
  cargas: Map<Familia, Promise<boolean>>,
  esperarAVez: () => Promise<void>,
  marcados: Element[][],
): Promise<ResultadoDasFontes> {
  const plano: { atual: PlanoDaTroca | null } = { atual: null };
  const raiz = ambiente.documento.documentElement;
  const naReserva = (familia: Familia) =>
    familiasNaReserva(raiz.getAttribute(ATRIBUTO_FONTES)).includes(familia);
  let falhou = false;
  for (const [familia, carga] of cargas) {
    if (!(await carga)) {
      falhou = true; // fica na reserva, e a outra entra
      continue;
    }
    // sem acesso ao DOM (documento de teste), nenhum bloco: a Inter troca de uma vez
    if (familia === "inter" && arvoreDoDocumento(ambiente.documento))
      for (let passos = 0; passos < PASSOS_DA_TROCA; passos++) {
        await esperarAVez();
        // relida a cada passo: se a marca saiu no meio (navegação para uma
        // página sem adiamento), para
        if (!naReserva("inter")) break;
        // lido depois da espera (o quadro já desenhou o passo anterior, o layout
        // está em dia): a página pode ter mudado nela
        const passo = proximoPassoDaTroca(ambiente, marcados, plano);
        if (passo.length === 0) break;
        for (const bloco of passo) bloco.setAttribute(ATRIBUTO_BLOCO_PRONTO, "");
        marcados.push(passo);
      }
    await esperarAVez();
    // relido na hora: se a marca saiu no meio (navegação para uma página sem
    // adiamento), não volta; a troca só tira famílias da reserva
    const agora = familiasNaReserva(raiz.getAttribute(ATRIBUTO_FONTES));
    if (agora.length === 0) return "sem-adiamento";
    const proximo = valorDoAtributo(agora.filter((f) => f !== familia));
    if (proximo === null) raiz.removeAttribute(ATRIBUTO_FONTES);
    else raiz.setAttribute(ATRIBUTO_FONTES, proximo);
  }
  // falha decidida pela carga, não pelo atributo: se a marca sumiu por fora
  // (rede de segurança, navegação) enquanto uma família falhava, nada de
  // "carregou", e o aparelho não lembra fontes que não chegaram
  if (falhou || fontesNaReserva(raiz)) return "falhou";
  return lembrarACarga(ambiente);
}

/**
 * A troca de uma vez (o /agendar, trocaEmPartes), como antes da E4c: as que
 * faltam carregam juntas e, se todas chegaram, a marca sai num passo só; se uma
 * falhar, a marca fica inteira e a página segue nas reservas métricas.
 */
async function trocarDeUmaVez(
  ambiente: Ambiente,
  faltam: readonly Familia[],
): Promise<ResultadoDasFontes> {
  const cargas = await Promise.all(faltam.map((familia) => baixar(ambiente.documento, familia)));
  if (cargas.some((carregou) => !carregou)) return "falhou";
  ambiente.documento.documentElement.removeAttribute(ATRIBUTO_FONTES);
  return lembrarACarga(ambiente);
}

/** O aparelho lembra quando as fontes carregaram (a validade do cache conta daí). */
function lembrarACarga(ambiente: Ambiente): ResultadoDasFontes {
  try {
    ambiente.armazenamento?.setItem(CHAVE_FONTES_NO_CACHE, String(Date.now()));
  } catch {
    // sem armazenamento, a próxima visita só adia de novo
  }
  return "carregou";
}

/** Quanto a reserva espera depois do load da janela antes de carregar as fontes. */
export const RESERVA_DAS_FONTES_MS = 4_000;

interface Janela {
  document: Pick<Document, "readyState">;
  addEventListener: (tipo: "load", ouvinte: () => void, opcoes: { once: true }) => void;
  removeEventListener: (tipo: "load", ouvinte: () => void) => void;
  setTimeout: (fn: () => void, ms: number) => ReturnType<typeof setTimeout>;
  clearTimeout: (id: ReturnType<typeof setTimeout>) => void;
  /** ausente no Safari antigo: lá a reserva carrega direto ao fim da espera */
  requestIdleCallback?: (fn: () => void, opcoes: { timeout: number }) => number;
  cancelIdleCallback?: (id: number) => void;
}

/**
 * Caminho de reserva do /agendar: se a página não carregar as fontes (não
 * montou, a rota deu erro), carrega depois do load da janela, de
 * RESERVA_DAS_FONTES_MS e de o navegador ficar ocioso (requestIdleCallback): numa
 * máquina lenta em que a rota ainda hidrata, a reserva espera a hidratação
 * terminar em vez de disputar a banda com ela (com teto de
 * RESERVA_DAS_FONTES_MS, para nunca ficar sem carregar). Com a página carregando antes, a
 * chamada daqui só encontra a marca já fora (sem-adiamento). Devolve o
 * cancelamento.
 */
export function agendarReservaDasFontes(
  carregarAgora: () => void,
  janela: Janela = window,
): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let ocioso: number | undefined;
  const depoisDaEspera = () => {
    // com teto: numa página sempre ocupada, carrega mesmo assim depois dele
    if (janela.requestIdleCallback)
      ocioso = janela.requestIdleCallback(carregarAgora, { timeout: RESERVA_DAS_FONTES_MS });
    else carregarAgora();
  };
  const depoisDoLoad = () => {
    timer = janela.setTimeout(depoisDaEspera, RESERVA_DAS_FONTES_MS);
  };
  if (janela.document.readyState === "complete") depoisDoLoad();
  else janela.addEventListener("load", depoisDoLoad, { once: true });
  return () => {
    janela.removeEventListener("load", depoisDoLoad);
    if (timer !== undefined) janela.clearTimeout(timer);
    if (ocioso !== undefined) janela.cancelIdleCallback?.(ocioso);
  };
}

/** A tela de agora é de celular (a mesma media do script do <head>)? */
function telaDeCelular(): boolean {
  return typeof window !== "undefined" && !!window.matchMedia?.(MEDIA_CELULAR).matches;
}

/**
 * Fora do /agendar, a marca sai (navegação interna para uma página pública):
 * lá as fontes da marca valem, mesmo com economia de dados, como sempre foi.
 * Nas páginas que adiam só no celular, ela fica só se a tela for de celular: em
 * tela larga (vindo do /agendar), sai na hora, como o preload delas manda.
 */
export function soltarFontesForaDaRota(
  caminho: string,
  documento: Document = document,
  celular: boolean = telaDeCelular(),
): boolean {
  if (rotaComFontesAdiadas(caminho)) return false;
  if (celular && paginaComFontesAdiadasNoCelular(caminho)) return false;
  if (!fontesNaReserva(documento.documentElement)) return false;
  documento.documentElement.removeAttribute(ATRIBUTO_FONTES);
  return true;
}
