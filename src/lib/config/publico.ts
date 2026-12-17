/**
 * Configuração pública (sem segredo), lida nos dois lados: aqui fica o que os
 * arquivos isomórficos precisam do ambiente. O que é só do servidor e o esquema
 * de todas as variáveis estão em `ambiente.server.ts`, nesta mesma pasta.
 *
 * Origem pública do site (esquema + host, sem barra no fim) — fonte única para
 * quem monta URL absoluta no SERVIDOR a partir do ambiente: retorno do Checkout,
 * onboarding do Connect, lembretes, canonical/og:url, RSS e sitemap.
 *
 * Ordem: PUBLIC_SITE_URL, SITE_ORIGIN, PUBLIC_APP_URL, PUBLIC_APP_HOST (host cru,
 * sem esquema) e, por fim, o endereço da marca. No deploy as quatro valem o mesmo
 * (docs/deploy/coolify-variaveis.md); antes cada arquivo lia uma delas numa ordem
 * diferente e repetia o endereço da marca à mão.
 *
 * Só aceita https; http só em localhost (desenvolvimento). Valor inválido é
 * ignorado e passa para o próximo da lista (a Stripe recusa URL sem esquema).
 * Também recusa host de um rótulo só e preview do Lovable.
 *
 * Falha FECHADO: variável configurada mas nenhuma válida faz origemDoSite()
 * LANÇAR (na requisição). Preview do Lovable, portanto, precisa de
 * PUBLIC_SITE_URL com uma origem https válida, senão checkout, Connect, lembretes
 * e webhook recusam em vez de apontar para produção.
 *
 * Premissas: o app é servido na RAIZ do domínio (devolve só a origem; caminho na
 * variável é descartado). A ordem unificada mudou a precedência em relação a
 * stripe.server (antes só SITE_ORIGIN); como o deploy põe o mesmo valor nas
 * quatro, nada muda — se um dia divergirem, vale PUBLIC_SITE_URL.
 *
 * Texto renderizado nos dois lados (React) NÃO deve usar isto: no navegador não
 * há process.env e o valor divergiria do servidor; ali use MARCA.origem.
 */
import { MARCA } from "@/lib/infra/marca";

/**
 * Nomes públicos (sem segredo) que os arquivos isomórficos leem do processo.
 * Cada um também está no ESQUEMA de `ambiente.server.ts` (o teste
 * `config-ambiente` confere): este arquivo não importa o módulo do servidor
 * porque roda no navegador.
 */
export const NOMES_PUBLICOS = [
  "SUPABASE_URL",
  "SUPABASE_PUBLISHABLE_KEY",
  "PUBLIC_SITE_URL",
  "SITE_ORIGIN",
  "PUBLIC_APP_URL",
  "PUBLIC_APP_HOST",
  "INDEXNOW_KEY",
] as const;
export type NomePublico = (typeof NOMES_PUBLICOS)[number];

/**
 * Valor público do processo, lido na hora. No navegador não há `process` e a
 * resposta é `undefined` (sem lançar). Vazio ou só espaços conta como ausente,
 * como em `lerAmbiente`.
 */
export function lerAmbientePublico(nome: NomePublico): string | undefined {
  if (typeof process === "undefined" || !process.env) return undefined;
  const valor = process.env[nome];
  return valor === undefined || valor.trim() === "" ? undefined : valor;
}

const LOCAIS = new Set(["localhost", "127.0.0.1", "[::1]"]);
const PREVIEW = /(^|\.)(lovable\.app|lovableproject\.com)$|^project--/i;

/** Origem normalizada de um valor do ambiente, ou null se não servir. */
export function normalizarOrigem(bruto: string | null | undefined): string | null {
  const valor = bruto?.trim();
  if (!valor) return null;
  const comEsquema = /^[a-z][a-z0-9+.-]*:\/\//i.test(valor)
    ? valor
    : `${LOCAIS.has(valor.split(/[:/]/)[0]) ? "http" : "https"}://${valor.replace(/^\/+/, "")}`;
  try {
    const url = new URL(comEsquema);
    const local = LOCAIS.has(url.hostname);
    // host de um rótulo só ("x", "app") não é domínio público: lixo de configuração
    if (!local && !url.hostname.includes(".")) return null;
    // preview efêmero do Lovable nunca é origem pública (public-url.ts diz o mesmo):
    // webhook ou retorno de pagamento apontado para ele se perde
    if (PREVIEW.test(url.hostname)) return null;
    if (url.protocol === "https:") return url.origin;
    if (url.protocol === "http:" && local) return url.origin;
  } catch {
    // inválido: cai no próximo da lista
  }
  return null;
}

type Ambiente = Partial<
  Record<"PUBLIC_SITE_URL" | "SITE_ORIGIN" | "PUBLIC_APP_URL" | "PUBLIC_APP_HOST", string>
>;

function ambienteAtual(): Ambiente {
  return typeof process !== "undefined" && process.env ? (process.env as Ambiente) : {};
}

const NOMES = ["PUBLIC_SITE_URL", "SITE_ORIGIN", "PUBLIC_APP_URL", "PUBLIC_APP_HOST"] as const;
let avisadoDivergencia = false;

/** Variáveis definidas que apontam para origens diferentes (deve ser vazio). */
export function origensDivergentes(env: Ambiente = ambienteAtual()): string[] {
  const vistas = new Map<string, string>();
  for (const nome of NOMES) {
    const origem = normalizarOrigem(env[nome]);
    if (origem && !vistas.has(origem)) vistas.set(origem, nome);
  }
  return vistas.size > 1 ? [...vistas].map(([o, n]) => `${n}=${o}`) : [];
}

/** Origem pública do site para URLs absolutas montadas no servidor. */
export function origemDoSite(env: Ambiente = ambienteAtual()): string {
  // O deploy põe o mesmo valor nas quatro; se divergirem, a URL de pagamento
  // depende da ordem — confere UMA vez (o ambiente não muda em execução) e avisa.
  if (!avisadoDivergencia) {
    avisadoDivergencia = true;
    const divergentes = origensDivergentes(env);
    if (divergentes.length) {
      console.warn(
        `[origem-do-site] variáveis de origem divergentes (vale a primeira): ${divergentes.join(", ")}`,
      );
    }
  }
  for (const nome of NOMES) {
    const origem = normalizarOrigem(env[nome]);
    if (origem) return origem;
  }
  // Variável configurada mas nenhuma válida (ex.: http fora de localhost, preview
  // do Lovable): FALHA FECHADO. Cair no endereço de produção mandaria o retorno do
  // pagamento ou o webhook de um ambiente para outro sem ninguém perceber.
  if (NOMES.some((n) => env[n]?.trim())) {
    throw new Error(
      `[origem-do-site] nenhuma de ${NOMES.join(", ")} é uma origem válida (https; http só em localhost; sem preview do Lovable)`,
    );
  }
  // Nada configurado: o endereço da marca é o padrão.
  return MARCA.origem;
}
