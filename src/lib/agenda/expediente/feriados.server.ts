/**
 * Feriados nacionais do Brasil pela BrasilAPI (https://brasilapi.com.br/api/feriados/v1/{ano}).
 *
 * Mesmo cuidado de src/lib/conteudo/novidades.server.ts: só o host EXATO, em https, sem
 * seguir redirecionamento para fora; IP checado na própria conexão (lookupSeguro,
 * sem janela de DNS rebinding); tempo limite; corpo lido com teto de tamanho.
 * Resultado em cache por ano (24 h); falha não derruba o painel, só devolve null.
 */

import { request } from "node:https";
import { Readable } from "node:stream";

import { lerComLimite, lookupSeguro } from "../../conteudo/novidades.server";

export type Feriado = {
  /** YYYY-MM-DD (data civil, sem fuso). */
  data: string;
  nome: string;
};

const HOST = "brasilapi.com.br";
const TEMPO_LIMITE_MS = 6000;
const TAMANHO_MAXIMO = 64_000;
const CACHE_MS = 24 * 60 * 60 * 1000;
const ESPERA_APOS_FALHA_MS = 5 * 60 * 1000;
const MAX_FERIADOS = 40;
const MAX_REDIRECIONAMENTOS = 2;

const ANO_MINIMO = 2000;
const ANO_MAXIMO = 2100;

export function urlFeriados(ano: number): string {
  return `https://${HOST}/api/feriados/v1/${ano}`;
}

/** Data civil válida (o Date não pode "rolar" 2026-02-30 para março). */
export function dataValida(data: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(data)) return false;
  const [a, m, d] = data.split("-").map(Number);
  const dt = new Date(Date.UTC(a, m - 1, d));
  return dt.getUTCFullYear() === a && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

/**
 * Valida a resposta da BrasilAPI: lista de { date, name } do próprio ano, só
 * feriados nacionais, sem repetir data, em ordem. Qualquer coisa fora do formato
 * é descartada (o texto vem de fora e vai para a tela e para o banco).
 */
export function lerFeriados(json: unknown, ano: number): Feriado[] | null {
  if (!Array.isArray(json)) return null;
  const vistos = new Set<string>();
  const lista: Feriado[] = [];
  for (const bruto of json.slice(0, MAX_FERIADOS)) {
    if (!bruto || typeof bruto !== "object") continue;
    const item = bruto as Record<string, unknown>;
    const data = typeof item.date === "string" ? item.date : "";
    const nome =
      typeof item.name === "string"
        ? [...item.name]
            .filter(
              (c) => c.charCodeAt(0) >= 32 && c.charCodeAt(0) !== 127 && c !== "<" && c !== ">",
            )
            .join("")
            .replace(/\s+/g, " ")
            .trim()
        : "";
    const tipo = typeof item.type === "string" ? item.type : "national";
    if (tipo !== "national") continue;
    if (!dataValida(data) || !data.startsWith(`${ano}-`)) continue;
    if (!nome || nome.length > 80) continue;
    if (vistos.has(data)) continue;
    vistos.add(data);
    lista.push({ data, nome });
  }
  if (!lista.length) return null;
  return lista.sort((a, b) => a.data.localeCompare(b.data));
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
          "user-agent": "BrizuFeriados/1.0 (+https://brizu.com.br)",
          accept: "application/json",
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

/** Só https, host exato da BrasilAPI, sem porta, só o caminho de feriados. */
function destinoPermitido(bruto: string): string | null {
  try {
    const url = new URL(bruto);
    if (url.protocol !== "https:" || url.hostname !== HOST || url.port) return null;
    if (!url.pathname.startsWith("/api/feriados/v1/")) return null;
    return url.toString();
  } catch {
    return null;
  }
}

async function baixar(ano: number): Promise<Feriado[] | null> {
  const controle = new AbortController();
  const timer = setTimeout(() => controle.abort(), TEMPO_LIMITE_MS);
  try {
    let url: string | null = urlFeriados(ano);
    let resposta: Response | null = null;
    for (let salto = 0; salto <= MAX_REDIRECIONAMENTOS; salto++) {
      url = destinoPermitido(url);
      if (!url) return null;
      resposta = await transporte(url, controle.signal);
      if (resposta.status < 300 || resposta.status >= 400) break;
      const destino = resposta.headers.get("location");
      await resposta.body?.cancel().catch(() => {});
      if (!destino || salto === MAX_REDIRECIONAMENTOS) return null;
      url = new URL(destino, url).toString(); // validado no início do próximo salto
    }
    if (!resposta || !resposta.ok) {
      await resposta?.body?.cancel().catch(() => {});
      return null;
    }
    const texto = await lerComLimite(resposta, TAMANHO_MAXIMO);
    if (texto === null) return null;
    return lerFeriados(JSON.parse(texto), ano);
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

type Entrada = { em: number; feriados: Feriado[] | null; falhouEm: number };
const cache = new Map<number, Entrada>();
const emVoo = new Map<number, Promise<void>>();

/** Só para testes: zera o estado do módulo. */
export function _zerarFeriadosParaTeste(): void {
  cache.clear();
  emVoo.clear();
}

/**
 * Feriados nacionais do ano, em ordem de data. Cache de 24 h por ano; uma
 * atualização por ano de cada vez; depois de falha, espera 5 min e continua
 * servindo o último resultado bom (se houver). null = fonte indisponível.
 */
export async function buscarFeriados(ano: number): Promise<Feriado[] | null> {
  if (!Number.isInteger(ano) || ano < ANO_MINIMO || ano > ANO_MAXIMO) return null;
  const agora = Date.now();
  const atual = cache.get(ano);
  const vencido = !atual?.feriados || agora - atual.em > CACHE_MS;
  const emEspera = !!atual && agora - atual.falhouEm < ESPERA_APOS_FALHA_MS;
  if (vencido && !emEspera) {
    let pendente = emVoo.get(ano);
    if (!pendente) {
      pendente = baixar(ano)
        .then((feriados) => {
          const anterior = cache.get(ano);
          if (feriados) cache.set(ano, { em: Date.now(), feriados, falhouEm: 0 });
          else
            cache.set(ano, {
              em: anterior?.em ?? 0,
              feriados: anterior?.feriados ?? null,
              falhouEm: Date.now(),
            });
        })
        .finally(() => emVoo.delete(ano));
      emVoo.set(ano, pendente);
    }
    await pendente;
  }
  return cache.get(ano)?.feriados ?? null;
}
