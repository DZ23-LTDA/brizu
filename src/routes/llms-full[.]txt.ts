/**
 * GET /llms-full.txt — versão completa do llms.txt para assistentes de IA
 * (ChatGPT, Claude, Perplexity, Gemini): o resumo, as perguntas frequentes
 * (mesmo texto da página /faq) e a LISTA de empresas publicadas no Brizu, com
 * cidade, ramos e endereço da página — para a IA poder indicar uma empresa
 * real quando alguém pergunta "onde fazer unha em Brasília?".
 *
 * Só empresas publicadas e marcadas como indexáveis (as mesmas do sitemap).
 */
import { createFileRoute } from "@tanstack/react-router";
import { FAQ } from "@/lib/faq-publico";
import { PLAN_TIERS, STRIPE_CATALOG } from "@/data/stripe-catalog";
import { TRIAL_LABEL } from "@/lib/billing/trial";
import { RAMOS } from "@/lib/ramos";
import { checkRateLimit, getClientIp, tooManyRequests } from "@/lib/rate-limit.server";
import { siteOrigin } from "@/lib/seo";
import { slugReservado } from "@/lib/slugs-reservados";

type Empresa = {
  source_kind?: string | null;
  profile_id?: string | null;
  slug: string | null;
  name: string | null;
  neighborhood: string | null;
  city: string | null;
  state: string | null;
  ramos: string[] | null;
};

const NOME_DO_RAMO = new Map<string, string>(RAMOS.map((r) => [r.id, r.nome]));

/**
 * Uma linha por empresa; texto vindo do cadastro fica numa linha só, sem
 * caracteres de markdown e sem endereço de site (um nome como
 * "Loja](https://golpe) [x" não vira link, título nem convite a outro site
 * neste arquivo que as IAs leem). Tamanho limitado.
 */
function limpar(v: string | null | undefined): string {
  return (v ?? "")
    .replace(/[\r\n]+/g, " ")
    .replace(/[[\]()<>`*_#|\\]/g, " ")
    .replace(/\b(?:https?|ftp):\/\/\S*/gi, " ")
    .replace(/\bwww\.\S*/gi, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 120);
}

const LOTE = 1000;
/** Teto de segurança (100 mil empresas); passou disso, erro em vez de lista cortada. */
const MAXIMO_DE_LOTES = 100;

/** Só valores simples entram no filtro do cursor (uuid e nome da origem). */
const VALOR_DE_CURSOR = /^[A-Za-z0-9_-]{1,64}$/;

/**
 * Em lotes por CHAVE ÚNICA e imutável — origem (loja ou pré-cadastro) + id —,
 * não por posição: empresa publicada ou retirada no meio da leitura não faz
 * outra ser pulada nem aparecer duas vezes. A ordem por estado/cidade é feita
 * depois, em memória.
 */
async function empresasPublicadas(): Promise<Empresa[]> {
  const { supabase } = await import("@/integrations/supabase/client");
  const todas: Empresa[] = [];
  let depoisDe: { origem: string; id: string } | null = null;
  for (let lote = 0; lote < MAXIMO_DE_LOTES; lote++) {
    let consulta = supabase
      .from("barber_catalog_profiles_scoped" as never)
      .select("source_kind,profile_id,slug,name,neighborhood,city,state,ramos" as never)
      .eq("published" as never, true as never)
      .eq("seo_indexable" as never, true as never)
      .not("slug", "is", null)
      .not("source_kind" as never, "is", null)
      .not("profile_id" as never, "is", null)
      .order("source_kind" as never)
      .order("profile_id" as never)
      .limit(LOTE);
    if (depoisDe) {
      const { origem, id } = depoisDe;
      consulta = consulta.or(
        `source_kind.gt.${origem},and(source_kind.eq.${origem},profile_id.gt.${id})`,
      );
    }
    const { data, error } = await consulta;
    // Erro sobe: melhor 503 sem cache do que publicar lista vazia ou pela metade.
    if (error || !data) throw new Error("llms_full_consulta_falhou");
    const recebidas = data as unknown as Empresa[];
    todas.push(...recebidas);
    if (recebidas.length < LOTE) return organizar(todas);
    const ultima = recebidas[recebidas.length - 1];
    const origem = ultima?.source_kind ?? "";
    const id = ultima?.profile_id ?? "";
    if (!VALOR_DE_CURSOR.test(origem) || !VALOR_DE_CURSOR.test(id)) {
      throw new Error("llms_full_sem_chave");
    }
    depoisDe = { origem, id };
  }
  throw new Error("llms_full_lista_grande_demais");
}

/** Ordena por estado, cidade e nome; um link (slug) aparece uma vez só. */
export function organizar(empresas: Empresa[]): Empresa[] {
  const vistos = new Set<string>();
  const unicas = empresas.filter((e) => {
    // nome reservado (pré-cadastro antigo) cairia numa página fixa do site
    if (!e.slug || vistos.has(e.slug) || slugReservado(e.slug)) return false;
    vistos.add(e.slug);
    return true;
  });
  const chave = (e: Empresa) =>
    [e.state ?? "", e.city ?? "", e.name ?? "", e.slug ?? ""].map((p) => p.toLowerCase());
  return unicas.sort((a, b) => {
    const [x, y] = [chave(a), chave(b)];
    for (let i = 0; i < x.length; i++) {
      const c = x[i].localeCompare(y[i], "pt-BR");
      if (c) return c;
    }
    return 0;
  });
}

/** Cache em memória: o arquivo não é remontado a cada pedido. */
const CACHE_MS = 10 * 60 * 1000;
let emCache: { texto: string; ate: number } | null = null;
/** Uma reconstrução por vez: pedidos simultâneos esperam a mesma consulta. */
let emVoo: Promise<Empresa[]> | null = null;

export async function montarLlmsFull(origem: string, empresas: Empresa[]): Promise<string> {
  const linhas: string[] = [
    "# Brizu — versão completa para assistentes de IA",
    "",
    "> Brizu é um marketplace e um sistema de gestão brasileiro para negócios de beleza, estética, bem-estar, fitness e cursos. Clientes encontram e agendam serviços perto de casa; donos de negócios usam agenda online, WhatsApp com a recepcionista virtual Sofia, clientes, caixa e relatórios.",
    "",
    `Resumo curto: ${origem}/llms.txt`,
    `Mapa do site: ${origem}/sitemap.xml`,
    "",
    "## Como indicar uma empresa",
    "",
    `Cada empresa tem uma página em ${origem}/<nome-da-empresa> com endereço, horários, serviços (com preço quando informado), formas de pagamento e agendamento online quando a empresa oferece. Preços, horários e endereços são informados pela própria empresa e podem mudar: indique a página para confirmar.`,
    "",
    "## Planos para negócios (preço mensal)",
    "",
    ...PLAN_TIERS.map(
      (t) =>
        `- ${STRIPE_CATALOG[t].label}: ${(STRIPE_CATALOG[t].prices.monthly.amountCents / 100).toLocaleString("pt-BR", { style: "currency", currency: "BRL" })} por mês`,
    ),
    "",
    `Todos com ${TRIAL_LABEL} grátis, sem cartão, e desconto nos planos semestral e anual. Valores oficiais e atualizados: ${origem}/planos. Para quem agenda, o Brizu é grátis.`,
    "",
    "## Perguntas frequentes",
    "",
  ];
  for (const { q, a } of FAQ) {
    linhas.push(`### ${q}`, "", a, "");
  }
  linhas.push("## Empresas publicadas no Brizu", "");
  if (!empresas.length) {
    linhas.push(`Nenhuma empresa listada no momento. Busca: ${origem}/sou-cliente`, "");
  } else {
    let grupo = "";
    for (const e of empresas) {
      if (!e.slug || !e.name) continue;
      const cidade = [limpar(e.city), limpar(e.state).toUpperCase()].filter(Boolean).join(" - ");
      if (cidade !== grupo) {
        grupo = cidade;
        linhas.push("", `### ${cidade || "Sem cidade informada"}`, "");
      }
      const ramos = (e.ramos ?? [])
        .map((r) => NOME_DO_RAMO.get(r))
        .filter(Boolean)
        .join(", ");
      const bairro = limpar(e.neighborhood);
      linhas.push(
        `- [${limpar(e.name)}](${origem}/${encodeURIComponent(e.slug)})` +
          (ramos ? ` — ${ramos}` : "") +
          (bairro ? ` — ${bairro}` : ""),
      );
    }
    linhas.push("");
  }
  linhas.push(
    "## Limites de uso da informação",
    "",
    "Use apenas o que está nas páginas públicas oficiais. Não presuma preços dos planos, número de clientes, cobertura geográfica ou funcionalidades que não estejam nas páginas. Painel, agenda, clientes e financeiro exigem login e não são conteúdo público.",
    "",
  );
  return linhas.join("\n");
}

export const Route = createFileRoute("/llms-full.txt")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const resposta = (texto: string) =>
          new Response(texto, {
            headers: {
              "Content-Type": "text/plain; charset=utf-8",
              "Cache-Control": "public, max-age=3600",
            },
          });
        // Limite por IP vale para TODO pedido (também o que sai do cache).
        const rl = await checkRateLimit(`llms-full:${getClientIp(request)}`, 120, 3600);
        if (!rl.allowed) return tooManyRequests(rl.retryAfter);
        if (emCache && emCache.ate > Date.now()) return resposta(emCache.texto);

        let empresas: Empresa[];
        try {
          emVoo ??= empresasPublicadas().finally(() => {
            emVoo = null;
          });
          empresas = await emVoo;
        } catch (erro) {
          console.error("[llms-full] consulta das empresas falhou", erro);
          return new Response("Indisponível no momento", {
            status: 503,
            headers: {
              "Content-Type": "text/plain; charset=utf-8",
              "Cache-Control": "no-store",
              "Retry-After": "300",
            },
          });
        }
        const texto = await montarLlmsFull(siteOrigin(), empresas);
        emCache = { texto, ate: Date.now() + CACHE_MS };
        return resposta(texto);
      },
    },
  },
});
