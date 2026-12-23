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
 * - o script inline do <head> (scriptDasFontes) marca <html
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

/**
 * Scripts inline do <head>: marcam o documento antes da primeira pintura. A raiz
 * escolhe um pela rota em que a página abriu (scriptDasFontes), e as outras rotas
 * não levam script nenhum. O do /agendar é o mesmo de antes da E4a, byte a byte;
 * o das páginas que adiam só no celular confere o caminho e a tela (um HTML
 * servido noutro caminho por cache ou proxy não marca a página errada) e tem a
 * rede de segurança (SALVAGUARDA_DAS_FONTES_MS).
 */
export const SCRIPT_FONTES_DO_AGENDAR = `(function(){try{if(location.pathname.indexOf(${JSON.stringify(
  PREFIXO_DA_ROTA,
)})!==0)return;var c=navigator.connection,poupa=!!(c&&c.saveData),noCache=false;try{var t=Number(localStorage.getItem(${JSON.stringify(
  CHAVE_FONTES_NO_CACHE,
)}));var idade=Date.now()-t;noCache=t>0&&idade>=0&&idade<${VALIDADE_DO_CACHE_MS};}catch(e){}if(!poupa&&noCache)return;document.documentElement.setAttribute(${JSON.stringify(
  ATRIBUTO_FONTES,
)},${JSON.stringify(VALOR_ADIADAS)});}catch(e){}})();`;

export const SCRIPT_FONTES_DO_CELULAR = `(function(){try{var p=location.pathname;if(p.length>1)p=p.replace(/\\/+$/,"");if(${JSON.stringify(
  PAGINAS_COM_FONTES_ADIADAS_NO_CELULAR,
)}.indexOf(p)<0||!(window.matchMedia&&matchMedia(${JSON.stringify(MEDIA_CELULAR)}).matches))return;var c=navigator.connection,poupa=!!(c&&c.saveData),noCache=false;try{var t=Number(localStorage.getItem(${JSON.stringify(
  CHAVE_FONTES_NO_CACHE,
)}));var idade=Date.now()-t;noCache=t>0&&idade>=0&&idade<${VALIDADE_DO_CACHE_MS};}catch(e){}if(!poupa&&noCache)return;document.documentElement.setAttribute(${JSON.stringify(
  ATRIBUTO_FONTES,
)},${JSON.stringify(VALOR_ADIADAS)});if(!poupa)window.addEventListener("load",function(){window.setTimeout(function(){var r=document.documentElement;if((r.getAttribute(${JSON.stringify(
  ATRIBUTO_FONTES,
)})||"").indexOf(${JSON.stringify(VALOR_ADIADAS)})===0)r.removeAttribute(${JSON.stringify(ATRIBUTO_FONTES)});},${SALVAGUARDA_DAS_FONTES_MS});});}catch(e){}})();`;

/**
 * O script do <head> da rota em que a página abriu; vazio nas rotas que não
 * adiam. A raiz guarda a escolha do primeiro render (servidor e hidratação com o
 * mesmo caminho) e não troca ao navegar: o script só roda na carga da página.
 */
export function scriptDasFontes(caminho: string): string {
  if (rotaComFontesAdiadas(caminho)) return SCRIPT_FONTES_DO_AGENDAR;
  if (paginaComFontesAdiadasNoCelular(caminho)) return SCRIPT_FONTES_DO_CELULAR;
  return "";
}

export type Familia = "sora" | "inter";
/** A face de cada fonte da marca: um arquivo variável por família. */
const FACE: Record<Familia, string> = { sora: '700 1em "Sora"', inter: '400 1em "Inter"' };
/**
 * A Sora troca primeiro: ela só está nos títulos (h1–h4 e font-display), uma
 * troca pequena; a Inter, o corpo da página inteira, vem depois.
 */
const ORDEM_DA_TROCA: readonly Familia[] = ["sora", "inter"];

/** Quem está na reserva em cada valor do atributo (vazio: nada adiado). */
export function familiasNaReserva(valor: string | null): Familia[] {
  if (valor === VALOR_ADIADAS) return ["sora", "inter"];
  if (valor === VALOR_SO_INTER) return ["inter"];
  if (valor === VALOR_SO_SORA) return ["sora"];
  return [];
}

export function valorDoAtributo(naReserva: readonly Familia[]): string | null {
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

export interface JanelaDaTroca {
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

export interface Ambiente {
  documento: Document;
  janela: JanelaDaTroca;
  conexao?: { saveData?: boolean } | undefined;
  /** false: a troca vai de uma vez (o /agendar, trocaEmPartes); ausente, em partes */
  emPartes?: boolean;
  armazenamento?: Pick<Storage, "setItem"> | undefined;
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
  // as que faltam baixam juntas (é rede), na ordem da troca; só a troca, que custa
  // layout, muda conforme a página
  const cargas = new Map(
    ORDEM_DA_TROCA.filter((f) => faltam.includes(f)).map((f) => [f, baixar(ambiente.documento, f)]),
  );
  if (ambiente.emPartes === false) return trocarDeUmaVez(ambiente, cargas);
  // a troca em partes vem por import() (src/lib/troca-em-partes.ts), pedido junto
  // com as fontes: fica fora do bundle das rotas que não a usam. Se o módulo não
  // chegar (rede caindo, deploy novo), as fontes entram de uma vez.
  let modulo: typeof import("./troca-em-partes");
  try {
    modulo = await import("./troca-em-partes");
  } catch {
    return trocarDeUmaVez(ambiente, cargas);
  }
  return modulo.trocarEmPartes(ambiente, cargas);
}

/**
 * A troca de uma vez (o /agendar, trocaEmPartes), como antes da E4c: as que
 * faltam carregam juntas e, se todas chegaram, a marca sai num passo só; se uma
 * falhar, a marca fica inteira e a página segue nas reservas métricas.
 */
async function trocarDeUmaVez(
  ambiente: Ambiente,
  cargas: ReadonlyMap<Familia, Promise<boolean>>,
): Promise<ResultadoDasFontes> {
  const chegaram = await Promise.all(cargas.values());
  if (chegaram.some((carregou) => !carregou)) return "falhou";
  ambiente.documento.documentElement.removeAttribute(ATRIBUTO_FONTES);
  return lembrarACarga(ambiente);
}

/** O aparelho lembra quando as fontes carregaram (a validade do cache conta daí). */
export function lembrarACarga(ambiente: Ambiente): ResultadoDasFontes {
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
