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
 * - depois de hidratar, carregarFontesAdiadas baixa as duas, tira a marca e
 *   lembra quando carregou. Quem chama é a própria página do /agendar, no efeito
 *   que roda depois de a subárvore dela hidratar (com a lista de serviços já com o
 *   clique do React): o efeito da raiz rodava antes de a rota hidratar e as fontes
 *   disputavam a banda com a hidratação. Se a página não montar (erro da rota),
 *   a raiz tem um caminho de reserva (agendarReservaDasFontes): depois do load da
 *   janela e de RESERVA_DAS_FONTES_MS, carrega do mesmo jeito; as fontes nunca
 *   ficam sem carregar;
 * - fora do /agendar a marca nunca fica (soltarFontesForaDaRota): quem sai do
 *   /agendar sem as fontes (economia de dados, rede falhando) volta a ver a
 *   marca nas outras páginas.
 * Nas páginas públicas de marca (home, planos...) nada disso vale: lá o
 * preload continua, porque a primeira impressão da marca pesa mais.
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
export const PAGINAS_COM_FONTES_ADIADAS_NO_CELULAR: readonly string[] = [
  "/",
  "/planos",
  "/funcionalidades",
];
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
 * marca ainda estiver inteira ("adiadas", nenhuma troca começou), o próprio
 * script a tira e as fontes entram pelo CSS. Longe da reserva (load + 4 s + o
 * ocioso), para não disputar com ela; com economia de dados, não vale.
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
)},${JSON.stringify(VALOR_ADIADAS)});if(!poupa)window.addEventListener("load",function(){window.setTimeout(function(){var r=document.documentElement;if(r.getAttribute(${JSON.stringify(
  ATRIBUTO_FONTES,
)})===${JSON.stringify(VALOR_ADIADAS)})r.removeAttribute(${JSON.stringify(ATRIBUTO_FONTES)});},${SALVAGUARDA_DAS_FONTES_MS});});}catch(e){}})();`;

/** A face de cada fonte da marca: um arquivo variável por família. */
const FACES_DA_MARCA = ['400 1em "Inter"', '700 1em "Sora"'];

export type ResultadoDasFontes = "sem-adiamento" | "economia-de-dados" | "carregou" | "falhou";

interface Ambiente {
  documento: Document;
  conexao?: { saveData?: boolean } | undefined;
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
    conexao: (navigator as Navigator & { connection?: { saveData?: boolean } }).connection,
    armazenamento,
  };
}

/** Uma carga em curso por documento: a página e a reserva não baixam duas vezes. */
const cargasEmCurso = new WeakMap<Document, Promise<ResultadoDasFontes>>();

/**
 * Chamada depois da hidratação. Baixa a Inter e a Sora e tira a marca do
 * <html>, quando ela estiver lá e a pessoa não pedir economia de dados. Se o
 * download falhar, a página segue nas reservas. Chamadas ao mesmo tempo dividem
 * a mesma carga; terminada (ou falhada), uma nova chamada tenta de novo.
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

async function carregar(ambiente: Ambiente): Promise<ResultadoDasFontes> {
  const raiz = ambiente.documento.documentElement;
  if (raiz.getAttribute(ATRIBUTO_FONTES) !== VALOR_ADIADAS) return "sem-adiamento";
  if (ambiente.conexao?.saveData) return "economia-de-dados";
  try {
    const faces = await Promise.all(FACES_DA_MARCA.map((f) => ambiente.documento.fonts.load(f)));
    if (faces.some((lista) => !lista.some((face) => face.status === "loaded"))) return "falhou";
  } catch {
    return "falhou";
  }
  raiz.removeAttribute(ATRIBUTO_FONTES);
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
  if (documento.documentElement.getAttribute(ATRIBUTO_FONTES) !== VALOR_ADIADAS) return false;
  documento.documentElement.removeAttribute(ATRIBUTO_FONTES);
  return true;
}
