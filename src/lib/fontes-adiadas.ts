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
 *   lembra quando carregou;
 * - fora do /agendar a marca nunca fica (soltarFontesForaDaRota): quem sai do
 *   /agendar sem as fontes (economia de dados, rede falhando) volta a ver a
 *   marca nas outras páginas.
 * Nas páginas públicas de marca (home, planos...) nada disso vale: lá o
 * preload continua, porque a primeira impressão da marca pesa mais.
 */

export const ATRIBUTO_FONTES = "data-fontes";
export const VALOR_ADIADAS = "adiadas";
/** Quando as fontes carregaram neste aparelho (ms desde 1970): estão no cache do navegador. */
export const CHAVE_FONTES_NO_CACHE = "brizu-fontes-no-cache";
/** Por quanto tempo a carga anterior vale como "no cache": o Safari limpa o de site pouco usado em 7 dias. */
export const VALIDADE_DO_CACHE_MS = 7 * 24 * 60 * 60 * 1000;
const PREFIXO_DA_ROTA = "/agendar/";

/** As fontes da marca ficam fora do caminho até a hidratação nesta rota? */
export function rotaComFontesAdiadas(caminho: string): boolean {
  return caminho.startsWith(PREFIXO_DA_ROTA);
}

/** Script inline do <head>: marca o documento antes da primeira pintura. */
export const SCRIPT_FONTES_ADIADAS = `(function(){try{if(location.pathname.indexOf(${JSON.stringify(
  PREFIXO_DA_ROTA,
)})!==0)return;var c=navigator.connection,poupa=!!(c&&c.saveData),noCache=false;try{var t=Number(localStorage.getItem(${JSON.stringify(
  CHAVE_FONTES_NO_CACHE,
)}));var idade=Date.now()-t;noCache=t>0&&idade>=0&&idade<${VALIDADE_DO_CACHE_MS};}catch(e){}if(!poupa&&noCache)return;document.documentElement.setAttribute(${JSON.stringify(
  ATRIBUTO_FONTES,
)},${JSON.stringify(VALOR_ADIADAS)});}catch(e){}})();`;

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

/**
 * Chamada depois da hidratação. Baixa a Inter e a Sora e tira a marca do
 * <html>, quando ela estiver lá e a pessoa não pedir economia de dados. Se o
 * download falhar, a página segue nas reservas.
 */
export async function carregarFontesAdiadas(
  ambiente: Ambiente = ambienteDoNavegador(),
): Promise<ResultadoDasFontes> {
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

/**
 * Fora do /agendar, a marca sai (navegação interna para uma página pública):
 * lá as fontes da marca valem, mesmo com economia de dados, como sempre foi.
 */
export function soltarFontesForaDaRota(caminho: string, documento: Document = document): boolean {
  if (rotaComFontesAdiadas(caminho)) return false;
  if (documento.documentElement.getAttribute(ATRIBUTO_FONTES) !== VALOR_ADIADAS) return false;
  documento.documentElement.removeAttribute(ATRIBUTO_FONTES);
  return true;
}
