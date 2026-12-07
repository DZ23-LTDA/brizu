/**
 * Consentimento de cookies (LGPD) e Google Tag Manager.
 *
 * Regra: o GTM (e tudo que ele carrega, como o Google Analytics) SÓ é
 * carregado depois que a pessoa clica em "Aceitar". Sem escolha, ou com
 * "Só os essenciais", nenhum script de medição é baixado e nenhum cookie de
 * análise é criado. O Google Consent Mode também é informado (padrão negado,
 * atualizado só no aceite).
 *
 * A escolha fica no navegador (localStorage) e pode ser mudada a qualquer
 * momento pelo link "Preferências de cookies" no rodapé.
 */

/** Contêiner do Google Tag Manager do Brizu (identificador público). */
export const GTM_ID = "GTM-W4W3W539";

const CHAVE = "brizu-consentimento-v1";
/** Muda quando a finalidade dos cookies mudar: quem já escolheu vê o aviso de novo. */
export const VERSAO_CONSENTIMENTO = 1;
/** A escolha vale por 12 meses; depois o aviso aparece de novo. */
const VALIDADE_MS = 365 * 24 * 60 * 60 * 1000;
const EVENTO_MUDOU = "brizu:consentimento";
const EVENTO_PREFERENCIAS = "brizu:preferencias-cookies";

export type Consentimento = "aceito" | "recusado";

type JanelaComGtm = Window & {
  dataLayer?: unknown[];
  gtag?: (...args: unknown[]) => void;
};

type Registro = { valor: Consentimento; versao: number; em: number };

/** Lê a escolha (com data e versão). Vencida ou de outra versão = sem escolha. */
export function lerConsentimento(agora: number = Date.now()): Consentimento | null {
  try {
    const bruto = window.localStorage.getItem(CHAVE);
    if (!bruto) return null;
    const r = JSON.parse(bruto) as Partial<Registro>;
    if (r.valor !== "aceito" && r.valor !== "recusado") return null;
    if (r.versao !== VERSAO_CONSENTIMENTO) return null;
    if (typeof r.em !== "number" || agora - r.em > VALIDADE_MS) return null;
    // data no futuro (relógio adiantado ou valor mexido) não vale
    if (r.em > agora + 24 * 60 * 60 * 1000) return null;
    return r.valor;
  } catch {
    return null;
  }
}

export function gravarConsentimento(valor: Consentimento): void {
  try {
    const registro: Registro = { valor, versao: VERSAO_CONSENTIMENTO, em: Date.now() };
    window.localStorage.setItem(CHAVE, JSON.stringify(registro));
  } catch {
    /* navegação privada: vale só nesta visita */
  }
  window.dispatchEvent(new CustomEvent(EVENTO_MUDOU, { detail: valor }));
}

export function aoMudarConsentimento(fn: (v: Consentimento) => void): () => void {
  const ouvir = (e: Event) => fn((e as CustomEvent<Consentimento>).detail);
  window.addEventListener(EVENTO_MUDOU, ouvir);
  return () => window.removeEventListener(EVENTO_MUDOU, ouvir);
}

/** Abre de novo o aviso para a pessoa mudar a escolha. */
export function abrirPreferenciasDeCookies(): void {
  window.dispatchEvent(new Event(EVENTO_PREFERENCIAS));
}

export function aoAbrirPreferencias(fn: () => void): () => void {
  window.addEventListener(EVENTO_PREFERENCIAS, fn);
  return () => window.removeEventListener(EVENTO_PREFERENCIAS, fn);
}

/**
 * Só mede no site oficial: em homologação, prévia ou qualquer outro domínio o
 * GTM não carrega (não suja os números). Teste no PC: só em modo de
 * desenvolvimento, só em localhost, e só com VITE_GTM_EM_TESTE=1 — nenhum
 * build publicado consegue ligar isso.
 */
export function gtmHabilitado(
  host: string = window.location.hostname,
  dev: boolean = import.meta.env.DEV,
  testeLocal: boolean = import.meta.env.VITE_GTM_EM_TESTE === "1",
): boolean {
  if (host === "brizu.com.br" || host === "www.brizu.com.br") return true;
  return dev && testeLocal && (host === "localhost" || host === "127.0.0.1");
}

function gtag(...args: unknown[]): void {
  const w = window as JanelaComGtm;
  w.dataLayer = w.dataLayer || [];
  w.dataLayer.push(args);
}

/** Carrega o GTM uma única vez, já com o consentimento concedido. */
export function carregarGtm(id: string = GTM_ID): boolean {
  if (!/^GTM-[A-Z0-9]+$/.test(id) || !gtmHabilitado()) return false;
  if (document.getElementById("brizu-gtm")) return true;
  const w = window as JanelaComGtm;
  w.gtag = w.gtag || gtag;
  // Consent Mode: padrão negado; esta função só roda depois do "Aceitar".
  gtag("consent", "default", {
    ad_storage: "denied",
    ad_user_data: "denied",
    ad_personalization: "denied",
    analytics_storage: "denied",
  });
  gtag("consent", "update", { analytics_storage: "granted" });
  w.dataLayer = w.dataLayer || [];
  w.dataLayer.push({ "gtm.start": Date.now(), event: "gtm.js" });
  const s = document.createElement("script");
  s.id = "brizu-gtm";
  s.async = true;
  s.src = `https://www.googletagmanager.com/gtm.js?id=${encodeURIComponent(id)}`;
  document.head.appendChild(s);
  return true;
}

/**
 * Entrou na área logada com o GTM já carregado (veio de uma página pública):
 * nega o consentimento (as tags do Google param de medir), apaga os cookies
 * de análise e remove o script — sem recarregar a página.
 */
export function desligarGtm(): void {
  if (!document.getElementById("brizu-gtm")) return;
  negarMedicao(() => undefined);
  document.getElementById("brizu-gtm")?.remove();
}

/**
 * Páginas onde a medição pode rodar: só as INSTITUCIONAIS (sem dados pessoais
 * no endereço). Agendamento, convites, troca de senha, checkout, painel e
 * qualquer outra página ficam de fora.
 */
const PAGINAS_MEDIDAS = [
  "/",
  "/sobre",
  "/planos",
  "/funcionalidades",
  "/faq",
  "/ajuda",
  "/contato",
  "/politica",
  "/termos",
  "/lgpd",
  "/saloes",
  "/esteticas",
];
const PREFIXOS_MEDIDOS = ["/blog", "/buscar", "/sou-cliente"];
/**
 * Parâmetros de endereço que podem acompanhar uma página medida. Só valores
 * controlados (campanha, página, slug de categoria, UF). Texto livre digitado
 * pela pessoa (busca `q`, `servico`, `cidade`) NÃO: o Analytics registraria o
 * endereço inteiro (TEC-10). Página com eles simplesmente não é medida.
 */
const PARAMETROS_OK = /^(utm_[a-z_]+|page|categoria|uf)$/;

/**
 * O VALOR também precisa ser controlado: nome permitido com e-mail, telefone
 * ou CPF dentro não é medido (revisão Codex, TEC-10).
 */
function valorControlado(chave: string, valor: string): boolean {
  if (chave === "page") return /^\d{1,4}$/.test(valor);
  // 8 ou mais dígitos no valor, com ou sem máscara (CPF 123.456.789-09,
  // telefone 11 99999-9999, CNPJ): parece documento ou telefone, não mede
  if ((valor.match(/\d/g)?.length ?? 0) >= 8) return false;
  if (chave === "uf") return /^[A-Za-z]{2}$/.test(valor);
  if (chave === "categoria") return /^[a-z0-9]+(-[a-z0-9]+)*$/.test(valor) && valor.length <= 40;
  // utm_*: identificador de campanha curto, sem @ e sem sequência longa de dígitos
  return /^[A-Za-z0-9._-]{1,60}$/.test(valor);
}

export function paginaMedida(pathname: string, search: string): boolean {
  const caminho = pathname.replace(/\/+$/, "") || "/";
  const permitido =
    PAGINAS_MEDIDAS.includes(caminho) ||
    PREFIXOS_MEDIDOS.some((p) => caminho === p || caminho.startsWith(p + "/"));
  if (!permitido) return false;
  for (const [chave, valor] of new URLSearchParams(search)) {
    if (!PARAMETROS_OK.test(chave) || !valorControlado(chave, valor)) return false;
  }
  return true;
}

/** Cookies de análise do Google (Analytics) que o GTM pode ter criado. */
export function apagarCookiesDeAnalise(): string[] {
  const nomes = document.cookie
    .split(";")
    .map((c) => c.split("=")[0].trim())
    .filter(
      (n) =>
        n === "_ga" ||
        n.startsWith("_ga_") ||
        n === "_gid" ||
        n.startsWith("_gat") ||
        n.startsWith("_gcl_") ||
        n.startsWith("_dc_gtm_"),
    );
  const host = window.location.hostname;
  const dominios = ["", host, `.${host}`, `.${host.replace(/^www\./, "")}`];
  for (const nome of nomes) {
    for (const d of dominios) {
      document.cookie = `${nome}=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/${d ? `; domain=${d}` : ""}`;
    }
  }
  return nomes;
}

/**
 * Recusou: se o GTM já tinha sido carregado (aceite anterior), a recusa vale
 * de verdade — avisa o Google (consentimento negado), apaga os cookies de
 * análise e recarrega a página. Como a escolha gravada agora é "recusado", o
 * GTM não é carregado de novo. Devolve true se vai recarregar.
 */
export function negarMedicao(recarregar: () => void = () => window.location.reload()): boolean {
  const carregado = !!document.getElementById("brizu-gtm");
  const w = window as JanelaComGtm;
  if (w.dataLayer) {
    gtag("consent", "update", {
      ad_storage: "denied",
      ad_user_data: "denied",
      ad_personalization: "denied",
      analytics_storage: "denied",
    });
  }
  apagarCookiesDeAnalise();
  if (carregado) {
    recarregar();
    return true;
  }
  return false;
}
