/**
 * Novidades da beleza: manchetes de revistas brasileiras via RSS.
 *
 * Mostramos só título, data, fonte e LINK para a matéria original (o texto é das
 * revistas; não copiamos). Sem imagens das revistas (evita hotlink e direito de
 * imagem). As mesmas manchetes servem de "radar de pautas" para o blog, que escreve
 * textos próprios (src/lib/conteudo/blog.server.ts).
 *
 * Fontes conferidas em 2026-11-23 (feed ativo, notícias do dia). Metrópoles
 * (notícias de 2023), MdeMulher (mistura receitas e moda) e Vogue/Glamour (feed
 * vazio) ficaram de fora.
 */

import { lookup as dnsLookup, type LookupAddress } from "node:dns";
import { request } from "node:https";
import { Readable } from "node:stream";

export type FonteNovidades = {
  id: string;
  nome: string;
  url: string;
  /** Host da revista: link de matéria só é aceito se for deste domínio. */
  dominio: string;
};

export const FONTES_NOVIDADES: readonly FonteNovidades[] = [
  {
    id: "claudia",
    nome: "Claudia",
    url: "https://claudia.abril.com.br/beleza/feed/",
    dominio: "claudia.abril.com.br",
  },
  {
    id: "capricho",
    nome: "Capricho",
    url: "https://capricho.abril.com.br/beleza/feed/",
    dominio: "capricho.abril.com.br",
  },
  {
    id: "boaforma",
    nome: "Boa Forma",
    url: "https://boaforma.abril.com.br/feed/",
    dominio: "boaforma.abril.com.br",
  },
];

export type Novidade = {
  titulo: string;
  link: string;
  fonte: string;
  publicadoEm: string | null;
};

const TEMPO_LIMITE_MS = 8000;
const TAMANHO_MAXIMO = 1_500_000;
const CACHE_MS = 60 * 60 * 1000;
const IDADE_MAXIMA_DIAS = 30;
const MAX_REDIRECIONAMENTOS = 3;

/** Entidade numérica fora do Unicode (feed malformado) vira vazio, sem RangeError. */
function caractere(codigo: number): string {
  return Number.isInteger(codigo) && codigo > 0 && codigo <= 0x10ffff
    ? String.fromCodePoint(codigo)
    : "";
}

function decodificar(texto: string): string {
  return texto
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .replace(/<[^>]+>/g, "")
    .replace(/&#(\d+);/g, (_, n: string) => caractere(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n: string) => caractere(parseInt(n, 16)))
    .replace(/&quot;/g, '"')
    .replace(/&apos;|&#039;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ")
    .trim();
}

function campo(item: string, nome: string): string | null {
  const m = item.match(new RegExp(`<${nome}(?:\\s[^>]*)?>([\\s\\S]*?)</${nome}>`, "i"));
  return m ? decodificar(m[1]) : null;
}

/** Link https do próprio domínio da revista (ou subdomínio); qualquer outro é descartado. */
function linkSeguro(bruto: string | null, dominio: string): string | null {
  if (!bruto) return null;
  try {
    const url = new URL(bruto);
    if (url.protocol !== "https:") return null;
    if (url.hostname !== dominio && !url.hostname.endsWith(`.${dominio}`)) return null;
    return url.toString();
  } catch {
    return null;
  }
}

/** Lê um RSS 2.0 e devolve as matérias válidas (exportado para teste). */
export function lerFeed(xml: string, fonte: FonteNovidades, agora = new Date()): Novidade[] {
  const itens = xml.match(/<item\b[\s\S]*?<\/item>/gi) ?? [];
  const limite = agora.getTime() - IDADE_MAXIMA_DIAS * 86_400_000;
  const lista: Novidade[] = [];
  for (const item of itens.slice(0, 40)) {
    const titulo = campo(item, "title");
    const link = linkSeguro(campo(item, "link"), fonte.dominio);
    if (!titulo || titulo.length < 8 || !link) continue;
    const data = campo(item, "pubDate");
    const quando = data ? new Date(data) : null;
    const valida = quando && !Number.isNaN(quando.getTime()) ? quando : null;
    if (valida && valida.getTime() < limite) continue;
    lista.push({
      titulo: titulo.slice(0, 180),
      link,
      fonte: fonte.nome,
      publicadoEm: valida ? valida.toISOString() : null,
    });
  }
  return lista;
}

/**
 * Lê o corpo em partes e desiste assim que passar de `limite` bytes, sem
 * carregar uma resposta gigante inteira na memória. Devolve null se estourar.
 */
export async function lerComLimite(resposta: Response, limite: number): Promise<string | null> {
  const declarado = Number(resposta.headers.get("content-length") ?? "");
  if (Number.isFinite(declarado) && declarado > limite) {
    await resposta.body?.cancel().catch(() => {});
    return null;
  }
  if (!resposta.body) return "";
  const leitor = resposta.body.getReader();
  const partes: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await leitor.read();
    if (done) break;
    total += value.byteLength;
    if (total > limite) {
      await leitor.cancel().catch(() => {});
      return null;
    }
    partes.push(value);
  }
  const tudo = new Uint8Array(total);
  let pos = 0;
  for (const p of partes) {
    tudo.set(p, pos);
    pos += p.byteLength;
  }
  return new TextDecoder("utf-8").decode(tudo);
}

/** IP que o servidor nunca deve tocar ao buscar feed externo (rede interna, metadata, etc.). */
export function ipInterno(ip: string): boolean {
  const v4 = ip.startsWith("::ffff:") ? ip.slice(7) : ip;
  const m = /^(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(v4);
  if (m) {
    const [a, b] = [Number(m[1]), Number(m[2])];
    return (
      a === 0 ||
      a === 10 ||
      a === 127 ||
      (a === 100 && b >= 64 && b <= 127) || // CGNAT
      (a === 169 && b === 254) || // link-local / metadata
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 192 && b === 0 && (Number(m[3]) === 0 || Number(m[3]) === 2)) || // 192.0.0/24 e TEST-NET-1
      (a === 198 && b === 51 && Number(m[3]) === 100) || // TEST-NET-2
      (a === 203 && b === 0 && Number(m[3]) === 113) || // TEST-NET-3
      (a === 198 && (b === 18 || b === 19)) ||
      a >= 224 // multicast e reservados
    );
  }
  const x = ip.toLowerCase();
  return (
    x === "::" ||
    x === "::1" ||
    x.startsWith("fc") ||
    x.startsWith("fd") || // ULA
    /^fe[89ab]/.test(x) || // link-local
    x.startsWith("ff") // multicast
  );
}

/** Só o host EXATO da revista (sem subdomínio, sem porta), em https. */
function destinoPermitido(bruto: string, fonte: FonteNovidades): string | null {
  try {
    const url = new URL(bruto);
    if (url.protocol !== "https:" || url.hostname !== fonte.dominio || url.port) return null;
    return url.toString();
  } catch {
    return null;
  }
}

type RetornoLookup = (
  erro: Error | null,
  endereco?: string | LookupAddress[],
  familia?: number,
) => void;

/**
 * `lookup` usado PELA PRÓPRIA CONEXÃO: o IP checado aqui é o IP conectado.
 * Não há segunda resolução entre validar e conectar (sem janela de DNS rebinding).
 */
export function lookupSeguro(
  hostname: string,
  opcoes: { all?: boolean; family?: number },
  retorno: RetornoLookup,
): void {
  dnsLookup(hostname, { all: true, family: opcoes?.family ?? 0 }, (erro, enderecos) => {
    if (erro) return retorno(erro);
    const lista = enderecos as LookupAddress[];
    if (!lista.length || lista.some((e) => ipInterno(e.address))) {
      return retorno(Object.assign(new Error("destino_interno"), { code: "EDESTINOINTERNO" }));
    }
    if (opcoes?.all) return retorno(null, lista);
    retorno(null, lista[0]!.address, lista[0]!.family);
  });
}

export type Transporte = (url: string, signal: AbortSignal) => Promise<Response>;

const transportePadrao: Transporte = (url, signal) =>
  new Promise((resolve, reject) => {
    const req = request(
      url,
      {
        method: "GET",
        signal,
        lookup: lookupSeguro as never,
        headers: {
          "user-agent": "BrizuNovidades/1.0 (+https://brizu.com.br)",
          accept: "application/rss+xml, application/xml;q=0.9, text/xml;q=0.8",
        },
      },
      (res) => {
        const status = res.statusCode ?? 0;
        if (status < 200 || status > 599) {
          res.destroy();
          reject(new Error("status_invalido"));
          return;
        }
        const headers = new Headers();
        for (const [k, v] of Object.entries(res.headers)) {
          if (v !== undefined) headers.set(k, Array.isArray(v) ? v.join(", ") : String(v));
        }
        const semCorpo = status === 204 || status === 304;
        if (semCorpo) res.resume();
        const corpo = semCorpo ? null : (Readable.toWeb(res) as ReadableStream<Uint8Array>);
        resolve(new Response(corpo, { status, headers }));
      },
    );
    req.on("error", reject);
    req.end();
  });

let transporte: Transporte = transportePadrao;

/** Só para testes: troca a rede por um dublê (null volta ao padrão). */
export function _usarTransporteParaTeste(t: Transporte | null): void {
  transporte = t ?? transportePadrao;
}

async function baixar(fonte: FonteNovidades): Promise<Novidade[]> {
  const controle = new AbortController();
  const timer = setTimeout(() => controle.abort(), TEMPO_LIMITE_MS);
  try {
    /*
     * Redirecionamento MANUAL: cada salto é conferido ANTES de ser seguido
     * (https + domínio da revista), no máximo 3. Assim o servidor nunca chega a
     * tocar um host fora da lista, nem de passagem.
     */
    let url: string | null = fonte.url;
    let resposta: Response | null = null;
    for (let salto = 0; salto <= MAX_REDIRECIONAMENTOS; salto++) {
      url = destinoPermitido(url, fonte);
      if (!url) return [];
      // node:https não segue 3xx sozinho: cada salto passa por destinoPermitido.
      resposta = await transporte(url, controle.signal);
      if (resposta.status < 300 || resposta.status >= 400) break;
      const destino = resposta.headers.get("location");
      await resposta.body?.cancel().catch(() => {});
      if (!destino || salto === MAX_REDIRECIONAMENTOS) return [];
      url = new URL(destino, url).toString(); // validado no início do próximo salto
    }
    if (!resposta || !resposta.ok) return [];
    const texto = await lerComLimite(resposta, TAMANHO_MAXIMO);
    if (texto === null) return [];
    return lerFeed(texto, fonte);
  } catch {
    return [];
  } finally {
    clearTimeout(timer);
  }
}

/** Falha geral (todas as fontes vazias/fora): espera isto antes de tentar de novo. */
const ESPERA_APOS_FALHA_MS = 5 * 60 * 1000;

let cache: { em: number; itens: Novidade[] } | null = null;
let ultimaFalhaEm = 0;
/** Atualização em andamento: visitas simultâneas esperam a MESMA, sem novos fetches. */
let emVoo: Promise<void> | null = null;

async function atualizar(): Promise<void> {
  const porFonte = await Promise.all(FONTES_NOVIDADES.map(baixar));
  const vistos = new Set<string>();
  const todas = porFonte
    .flat()
    .filter((n) => {
      const chave = n.titulo.toLowerCase();
      if (vistos.has(chave)) return false;
      vistos.add(chave);
      return true;
    })
    .sort((a, b) => (b.publicadoEm ?? "").localeCompare(a.publicadoEm ?? ""));
  if (todas.length) {
    cache = { em: Date.now(), itens: todas };
  } else {
    // Mantém o último resultado bom (se houver) e segura novas tentativas.
    ultimaFalhaEm = Date.now();
  }
}

/** Só para testes: zera o estado do módulo. */
export function _zerarNovidadesParaTeste(): void {
  cache = null;
  ultimaFalhaEm = 0;
  emVoo = null;
}

/**
 * Manchetes mais recentes de todas as fontes, sem repetir título, da mais nova
 * para a mais antiga. Cache de 1 hora em memória; uma fonte fora do ar não
 * derruba as outras. No máximo uma atualização por vez; depois de uma falha
 * geral, espera ESPERA_APOS_FALHA_MS e continua servindo o último resultado bom.
 */
export async function buscarNovidades(limite = 6): Promise<Novidade[]> {
  const agora = Date.now();
  const vencido = !cache || agora - cache.em > CACHE_MS;
  const emEspera = agora - ultimaFalhaEm < ESPERA_APOS_FALHA_MS;
  if (vencido && !emEspera) {
    emVoo ??= atualizar().finally(() => {
      emVoo = null;
    });
    await emVoo;
  }
  if (!cache) return [];
  // Intercala as fontes para o mural não ficar só com uma revista.
  const itens = cache.itens;
  const fila = FONTES_NOVIDADES.map((f) => itens.filter((n) => n.fonte === f.nome));
  const mural: Novidade[] = [];
  while (mural.length < limite && fila.some((q) => q.length)) {
    for (const q of fila) {
      const proximo = q.shift();
      if (proximo && mural.length < limite) mural.push(proximo);
    }
  }
  return mural;
}
