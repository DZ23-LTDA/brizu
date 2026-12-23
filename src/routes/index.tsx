import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useState, type FormEvent } from "react";
import { useQuery } from "@tanstack/react-query";

// `as never` nos `search` de /sou-cliente: o schema da vitrine transforma valores
// (catalogSearchSchema) e o tipo de entrada do router não aceita o objeto parcial.
// Os nomes conferem: q e cidade (src/lib/marketplace/search-params.ts).
import {
  CalendarDays,
  CreditCard,
  MessageCircle,
  Search,
  Store,
  Users,
  Wallet,
} from "lucide-react";

import { TRIAL_LABEL } from "@/lib/financeiro/billing/trial";
import { jsonLdSeguro, seoMeta } from "@/lib/conteudo/seo";
import {
  PUBLIC_BRANDS,
  organizationJsonLd,
  softwareApplicationJsonLd,
} from "@/lib/conteudo/discoverability";
import { MARCA } from "@/lib/infra/marca";
import { FAQ_HOME } from "@/lib/conteudo/faq-publico";
import type { RamoId } from "@/lib/loja/ramos";
import { listarNovidades } from "@/lib/conteudo/novidades.functions";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { PublicHeader } from "@/components/public/public-header";
import { PublicFooter } from "@/components/public/public-footer";
import { AppPromoSection } from "@/components/marketing/app-promo-section";
import { VitrineSistema } from "@/components/marketing/vitrine-sistema";
import { BrizuLogo } from "@/components/ui/BrandIdentity";

/*
 * Página inicial do Brizu, a partir do protótipo aprovado (projects/brizu-prototipo/
 * index.html). Ficaram de fora, de propósito, as partes do protótipo que ainda não
 * existem no app: classificados e "bem avaliados perto de você" (no protótipo eram
 * exemplos ilustrativos). Elas voltam quando forem reais. Nenhum número inventado.
 */

const IMG = "/marketing/brizu";

/** Atalhos de busca: caem na vitrine (/sou-cliente) já filtrada pelo termo. */
const BUSCAS_POPULARES = ["Corte", "Unhas em gel", "Sobrancelha", "Massagem", "Barba"];

/*
 * O Brizu vende atendimento individual com hora marcada (profissional + serviço +
 * duração): não tem turma, vaga por aula nem matrícula. Cada categoria abaixo aponta o
 * `ramo` do catálogo (src/lib/loja/ramos.ts) que ela representa, e o teste
 * tests/unit/vitrine-individual.test.ts confere que todos estão na vitrine (naVitrine).
 */

/** Cartões com foto. O primeiro é o destaque (ocupa duas colunas). */
const SEGMENTOS: {
  titulo: string;
  busca: string;
  img: string;
  alt: string;
  ramo: RamoId;
}[] = [
  {
    titulo: "Cabelo",
    busca: "Cabelo",
    img: "salao",
    alt: "Cabeleireira finalizando o cabelo ondulado de uma cliente sorridente",
    ramo: "salao",
  },
  {
    titulo: "Barba & visagismo",
    busca: "Barba",
    img: "barbearia",
    alt: "Barbeiro acertando a barba de um cliente com navalha",
    ramo: "barbearia",
  },
  {
    titulo: "Unhas",
    busca: "Unhas",
    img: "unhas",
    alt: "Manicure aplicando esmalte coral nas unhas de uma cliente",
    ramo: "nails",
  },
  {
    titulo: "Estética facial",
    busca: "Estética",
    img: "estetica",
    alt: "Esteticista fazendo tratamento facial relaxante",
    ramo: "estetica",
  },
  {
    titulo: "Massagem",
    busca: "Massagem",
    img: "massagem",
    alt: "Massagista fazendo massagem com pedras quentes",
    ramo: "massagem",
  },
  {
    titulo: "Tattoo & piercing",
    busca: "Tatuagem",
    img: "tattoo",
    alt: "Tatuador fazendo traço fino no antebraço de um cliente",
    ramo: "tattoo",
  },
  {
    titulo: "Terapias integrativas",
    busca: "Reiki",
    img: "terapias",
    alt: "Terapeuta fazendo reiki em uma cliente deitada numa sala tranquila",
    ramo: "holistico",
  },
];

/** Etiquetas rápidas, sem foto. */
const OUTRAS_CATEGORIAS: { nome: string; ramo: RamoId }[] = [
  { nome: "Sobrancelhas & cílios", ramo: "cilios" },
  { nome: "Estética corporal", ramo: "estetica" },
  { nome: "Maquiagem", ramo: "maquiagem" },
  { nome: "Depilação", ramo: "depilacao" },
  { nome: "Micropigmentação", ramo: "micro" },
  { nome: "Harmonização", ramo: "clinica" },
  { nome: "Podologia", ramo: "podologia" },
  { nome: "Bronzeamento", ramo: "bronze" },
  { nome: "Acupuntura", ramo: "holistico" },
];

const PASSOS = [
  {
    titulo: "Encontre",
    texto:
      "Busque pelo serviço e pela sua cidade. Veja fotos, serviços e horários de funcionamento.",
  },
  {
    titulo: "Escolha o horário",
    texto: "Só aparecem horários livres de verdade, com o profissional que você preferir.",
  },
  {
    titulo: "Pronto, é seu",
    texto: "Confirmação na hora e lembrete no WhatsApp quando o estabelecimento usa o Brizu.",
  },
];

// G3: cada recurso responde a uma dor do negócio, só com o que já funciona.
const RECURSOS = [
  {
    // mesmo traço e cor dos outros ícones da lista (o logo oficial é imagem e
    // não pega a cor da marca)
    icone: MessageCircle,
    // a Sofia no WhatsApp só volta a ser anunciada depois do I1 (G6, item 4)
    titulo: "Menos falta: lembrete com confirmação",
    texto:
      "Lembrete no WhatsApp 24 h e 2 h antes. O cliente confirma respondendo 1 e você vê na agenda quem confirmou.",
  },
  {
    icone: CreditCard,
    titulo: "Horário garantido: sinal no agendamento",
    texto:
      "Cobre um sinal na hora do agendamento, por Pix ou cartão. Pacotes e fidelidade também, conforme o que você ligar no painel.",
  },
  {
    icone: CalendarDays,
    titulo: "Menos tempo no WhatsApp: agenda online",
    texto:
      "O cliente vê os horários livres e agenda sozinho pelo seu link, a qualquer hora, sem você responder mensagem.",
  },
  {
    icone: Users,
    titulo: "Clientes, caixa e comissões",
    texto: "Histórico de cada cliente, comandas e comissões calculadas por serviço.",
  },
];

const PERGUNTAS = FAQ_HOME;

export const Route = createFileRoute("/")({
  head: () => ({
    ...seoMeta({
      title: "Brizu — agende salão, barbearia, estética e bem-estar perto de você",
      description:
        "Encontre e agende online cabelo, barba, unhas, estética, tattoo e massagem perto de você, com hora marcada. Para negócios: agenda, sinal via Pix, lembretes no WhatsApp e gestão.",
      path: "/",
      image: `${MARCA.origem}/assets/og-brizu.png`,
    }),
    scripts: [
      {
        type: "application/ld+json",
        children: jsonLdSeguro(softwareApplicationJsonLd(PUBLIC_BRANDS.barber)),
      },
      {
        type: "application/ld+json",
        children: jsonLdSeguro(organizationJsonLd(PUBLIC_BRANDS.barber)),
      },
      {
        type: "application/ld+json",
        children: jsonLdSeguro({
          "@context": "https://schema.org",
          "@type": "WebSite",
          "@id": `${MARCA.origem}/#website`,
          name: MARCA.nome,
          url: MARCA.origem,
          inLanguage: "pt-BR",
          publisher: { "@id": `${MARCA.origem}/#organization` },
          potentialAction: {
            "@type": "SearchAction",
            target: `${MARCA.origem}/sou-cliente?q={search_term_string}`,
            "query-input": "required name=search_term_string",
          },
        }),
      },
      {
        // mesmo texto da seção "Perguntas frequentes" visível nesta página
        type: "application/ld+json",
        children: jsonLdSeguro({
          "@context": "https://schema.org",
          "@type": "FAQPage",
          mainEntity: FAQ_HOME.map((item) => ({
            "@type": "Question",
            name: item.q,
            acceptedAnswer: { "@type": "Answer", text: item.a },
          })),
        }),
      },
    ],
  }),
  component: PaginaInicial,
});

function PaginaInicial() {
  return (
    <div className="min-h-screen bg-background text-foreground">
      <a
        href="#conteudo"
        className="sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:z-[60] focus:rounded-md focus:bg-gold focus:px-4 focus:py-2 focus:font-bold focus:text-gold-foreground"
      >
        Pular para o conteúdo
      </a>
      <PublicHeader />
      <main id="conteudo">
        <Hero />
        <Caminhos />
        <Segmentos />
        <ComoFunciona />
        <ParaNegocios />
        <VitrineSistema />
        <AppPromoSection
          logo={<BrizuLogo size={56} />}
          screenshot="/screenshots/brizu-hoje-mobile.png"
          className="border-y border-border bg-surface/40 text-foreground"
        />
        <Novidades />
        <Perguntas />
      </main>
      <PublicFooter />
    </div>
  );
}

function Hero() {
  const navigate = useNavigate();
  const [busca, setBusca] = useState("");
  const [cidade, setCidade] = useState("");

  function buscar(e: FormEvent) {
    e.preventDefault();
    navigate({
      to: "/sou-cliente",
      search: {
        ...(busca.trim() ? { q: busca.trim() } : {}),
        ...(cidade.trim() ? { cidade: cidade.trim() } : {}),
      },
    });
  }

  return (
    <section
      aria-labelledby="hero-titulo"
      data-conferido="home-hero"
      className="relative isolate overflow-hidden bg-marinho pb-16 pt-32 text-white sm:pb-24 sm:pt-40"
    >
      <img
        src={`${IMG}/hero-1600.webp`}
        srcSet={`${IMG}/hero-900.webp 900w, ${IMG}/hero-1600.webp 1600w`}
        sizes="100vw"
        width={1600}
        height={893}
        alt="Cliente sorrindo na cadeira do barbeiro e cliente rindo enquanto finaliza o cabelo, num estúdio de beleza iluminado"
        fetchPriority="high"
        className="absolute inset-0 -z-20 h-full w-full object-cover"
      />
      <div
        aria-hidden="true"
        className="absolute inset-0 -z-10 bg-gradient-to-r from-marinho/95 via-marinho/90 to-marinho/30 max-sm:via-marinho/85 max-sm:to-marinho/80"
      />
      <div className="mx-auto w-full max-w-6xl px-4">
        <div className="max-w-2xl">
          <h1 id="hero-titulo" className="titulo-hero mt-4">
            Agende beleza, estética e bem-estar <span className="text-gold">perto de você.</span>
          </h1>
          <p className="mt-5 max-w-xl text-lg leading-relaxed text-white/80">
            Cabelo, barba, unhas, estética, tattoo e massagem, com atendimento individual. Veja
            serviços e horários livres e agende em poucos toques.
          </p>

          <div role="search">
            <form
              onSubmit={buscar}
              className="mt-8 grid gap-3 rounded-2xl bg-white p-3 text-marinho shadow-xl sm:grid-cols-[1fr_1fr_auto]"
            >
              {/* o campo não tem contorno próprio: o foco aparece no rótulo inteiro (PUB-03) */}
              <label className="grid gap-1 rounded-lg px-2 focus-within:ring-2 focus-within:ring-marinho focus-within:ring-offset-2 focus-within:ring-offset-white">
                <span className="text-xs font-semibold">O que você procura?</span>
                <input
                  type="search"
                  value={busca}
                  onChange={(e) => setBusca(e.target.value)}
                  placeholder="Corte, unhas, massagem…"
                  autoComplete="off"
                  enterKeyHint="next"
                  className="min-w-0 bg-transparent py-1 text-base shadow-none outline-none placeholder:text-marinho/70 any-pointer-coarse:min-h-11"
                />
              </label>
              <label className="grid gap-1 rounded-lg border-t border-marinho/15 px-2 pt-2 focus-within:ring-2 focus-within:ring-marinho focus-within:ring-offset-2 focus-within:ring-offset-white sm:border-l sm:border-t-0 sm:pl-4 sm:pt-0">
                <span className="text-xs font-semibold">Onde?</span>
                <input
                  type="text"
                  value={cidade}
                  onChange={(e) => setCidade(e.target.value)}
                  placeholder="Cidade"
                  autoComplete="address-level2"
                  enterKeyHint="search"
                  className="min-w-0 bg-transparent py-1 text-base shadow-none outline-none placeholder:text-marinho/70 any-pointer-coarse:min-h-11"
                />
              </label>
              <Button
                type="submit"
                size="lg"
                className="h-12 gap-2 bg-gold text-gold-foreground hover:bg-gold/90"
              >
                <Search className="h-5 w-5" aria-hidden="true" />
                Buscar
              </Button>
            </form>
          </div>

          <ul aria-label="Buscas populares" className="mt-5 flex flex-wrap gap-2">
            {BUSCAS_POPULARES.map((termo) => (
              <li key={termo}>
                <Link
                  to="/sou-cliente"
                  search={{ q: termo }}
                  className="inline-flex items-center rounded-full border border-white/25 px-3 py-1.5 any-pointer-coarse:min-h-11 text-sm text-white/90 hover:bg-white/10"
                >
                  {termo}
                </Link>
              </li>
            ))}
          </ul>
        </div>
      </div>
    </section>
  );
}

function Caminhos() {
  return (
    <section aria-label="Escolha seu caminho" className="mx-auto w-full max-w-6xl px-4 pt-16">
      <div className="grid gap-4 md:grid-cols-2">
        <article className="rounded-2xl border border-border bg-card p-6 sm:p-8">
          <h2 className="titulo-bloco">Quero me cuidar</h2>
          <p className="mt-2 text-muted-foreground">
            Encontre quem combina com você e agende sem precisar ligar.
          </p>
          <ul className="mt-4 space-y-1.5 text-sm">
            <li>• Serviços e horários livres de verdade</li>
            <li>• Agendamento online, sem ligação</li>
            <li>• Lembrete pelo WhatsApp, quando o estabelecimento usa o Brizu</li>
          </ul>
          <Button asChild className="mt-6 bg-gold text-gold-foreground hover:bg-gold/90">
            <Link to="/sou-cliente">Explorar serviços</Link>
          </Button>
        </article>
        <article className="rounded-2xl bg-marinho p-6 text-white sm:p-8">
          <h2 className="titulo-bloco">Tenho um negócio</h2>
          {/* G3: o lado do negócio abre pelo prejuízo (falta, horário vago,
              horas no WhatsApp) e só cita o que o produto já faz */}
          <p className="mt-2 text-white/75">
            Cliente que falta sem avisar é horário vago e dinheiro perdido. E responder mensagem o
            dia inteiro toma o seu tempo.
          </p>
          <ul className="mt-4 space-y-1.5 text-sm text-white/90">
            <li>• Lembrete no WhatsApp: o cliente confirma respondendo 1</li>
            <li>• Sinal via Pix na hora de agendar</li>
            <li>• O cliente agenda sozinho pelo seu link, a qualquer hora</li>
            <li>• Teste grátis por {TRIAL_LABEL}, sem cartão</li>
          </ul>
          <Button asChild className="mt-6 bg-gold text-gold-foreground hover:bg-gold/90">
            <a href="#negocios">Conhecer o sistema</a>
          </Button>
        </article>
      </div>
    </section>
  );
}

/** Quantas "outras categorias" aparecem antes de "Ver todas" (PUB-03). */
const CATEGORIAS_VISIVEIS = 6;

function Segmentos() {
  // as demais seguem no HTML (SEO e links), só escondidas até pedir
  const [todas, setTodas] = useState(false);
  return (
    <section aria-labelledby="seg-titulo" className="mx-auto w-full max-w-6xl px-4 py-16">
      <h2 id="seg-titulo" className="titulo-secao">
        Para cada estilo, um especialista
      </h2>
      <p className="mt-3 max-w-2xl text-muted-foreground">
        Do degradê à drenagem, da manicure ao reiki. Atendimento individual, com hora marcada.
      </p>
      {/* 7 cartões: o destaque (Cabelo) ocupa duas colunas. 2 colunas no celular (1 + 3 pares) e
          4 de 640 px (sm) em diante (destaque + 2, depois 4): nenhuma fileira fica com cartão sozinho */}
      <div className="mt-8 grid grid-cols-2 gap-3 sm:grid-cols-4">
        {SEGMENTOS.map((seg, i) => {
          const destaque = i === 0;
          return (
            <Link
              key={seg.titulo}
              to="/sou-cliente"
              search={{ q: seg.busca }}
              className={cn(
                "group relative overflow-hidden rounded-2xl",
                destaque && "col-span-2 aspect-[16/10] sm:aspect-auto",
              )}
            >
              <img
                src={`${IMG}/${seg.img}.webp`}
                // todas as fotos da grade têm 600x745 (G6 item 9: as de 928 px eram
                // 2,5x mais pesadas para o mesmo quadradinho); o tamanho na tela vem da
                // classe (aspecto fixo), então nada se mexe quando a foto chega
                width={600}
                height={745}
                alt={seg.alt}
                loading="lazy"
                className={cn(
                  "w-full object-cover transition-transform duration-300 group-hover:scale-105",
                  destaque ? "absolute inset-0 h-full object-[50%_30%]" : "aspect-[4/5] h-full",
                )}
              />
              <span
                data-conferido="home-segmento"
                className={cn(
                  "absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/85 via-black/60 to-transparent p-3 pt-10 font-semibold text-white",
                  destaque && "text-lg sm:p-4 sm:pt-12",
                )}
              >
                {seg.titulo}
              </span>
            </Link>
          );
        })}
      </div>
      <ul
        id="outras-categorias"
        aria-label="Outras categorias"
        className="mt-6 flex flex-wrap gap-2"
      >
        {OUTRAS_CATEGORIAS.map((cat, i) => (
          <li key={cat.nome} hidden={!todas && i >= CATEGORIAS_VISIVEIS}>
            <Link
              to="/sou-cliente"
              search={{ q: cat.nome }}
              className="inline-flex items-center rounded-full border border-border px-3 py-1.5 any-pointer-coarse:min-h-11 text-sm hover:border-gold-ink hover:text-gold-ink"
            >
              {cat.nome}
            </Link>
          </li>
        ))}
        {OUTRAS_CATEGORIAS.length > CATEGORIAS_VISIVEIS && (
          <li>
            <button
              type="button"
              aria-expanded={todas}
              aria-controls="outras-categorias"
              onClick={() => setTodas((v) => !v)}
              className="inline-flex items-center rounded-full px-3 py-1.5 text-sm font-semibold text-gold-ink underline-offset-4 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background any-pointer-coarse:min-h-11"
            >
              {todas ? "Ver menos" : `Ver todas as categorias (${OUTRAS_CATEGORIAS.length})`}
            </button>
          </li>
        )}
      </ul>
    </section>
  );
}

function ComoFunciona() {
  return (
    <section aria-labelledby="como-titulo" className="mx-auto w-full max-w-6xl px-4 pb-16">
      <h2 id="como-titulo" className="titulo-secao">
        Agendar nunca foi tão simples
      </h2>
      <ol className="mt-8 grid gap-4 md:grid-cols-3">
        {PASSOS.map((passo, i) => (
          <li key={passo.titulo} className="rounded-2xl border border-border bg-card p-6">
            <span className="grid h-9 w-9 place-items-center rounded-full bg-gold font-bold text-gold-foreground">
              {i + 1}
            </span>
            <h3 className="titulo-subsecao mt-4">{passo.titulo}</h3>
            <p className="mt-1 text-sm text-muted-foreground">{passo.texto}</p>
          </li>
        ))}
      </ol>
    </section>
  );
}

function ParaNegocios() {
  return (
    <section
      id="negocios"
      aria-labelledby="negocios-titulo"
      className="bg-marinho py-16 text-white sm:py-24"
    >
      <div className="mx-auto grid w-full max-w-6xl items-center gap-10 px-4 lg:grid-cols-2">
        <div>
          <h2 id="negocios-titulo" className="titulo-secao">
            Falta sem aviso custa caro. Seu tempo no WhatsApp também.
          </h2>
          <p className="mt-3 text-white/75">
            Cada cliente que não aparece deixa um horário vago que ninguém mais pode usar. E cada
            &quot;tem horário amanhã?&quot; respondido à mão é tempo longe do atendimento. O Brizu
            cuida disso para salões, barbearias, clínicas e estúdios.
          </p>
          {/* G6, item 1: no celular, sem rolar, o que faz, o ganho em dinheiro e o
              teste grátis vêm antes da lista de recursos */}
          <p className="mt-4 rounded-xl border border-gold/40 bg-white/5 px-4 py-3 text-sm text-white">
            <strong className="text-gold">Menos horário perdido:</strong> cobre um sinal via Pix na
            hora do agendamento. Quem marca e não aparece não leva o seu horário de graça.
          </p>
          <div className="mt-6 flex flex-wrap gap-3">
            <Button asChild size="lg" className="bg-gold text-gold-foreground hover:bg-gold/90">
              <Link to="/login" search={{ cadastro: true }}>
                <Store className="mr-2 h-5 w-5" aria-hidden="true" />
                Testar grátis por {TRIAL_LABEL}
              </Link>
            </Button>
            <Button
              asChild
              size="lg"
              variant="outline"
              className="border-white/30 bg-transparent text-white hover:bg-white/10 hover:text-white"
            >
              <Link to="/planos">
                <Wallet className="mr-2 h-5 w-5" aria-hidden="true" />
                Ver planos
              </Link>
            </Button>
          </div>
          <p className="mt-3 text-sm text-white/60">
            Sem cartão. Você configura em poucos minutos.
          </p>
          <ul className="mt-8 space-y-5">
            {RECURSOS.map(({ icone: Icone, titulo, texto }) => (
              <li key={titulo} className="flex gap-4">
                <Icone className="mt-0.5 h-6 w-6 shrink-0 text-gold" aria-hidden="true" />
                <div>
                  <strong className="block">{titulo}</strong>
                  <span className="text-sm text-white/70">{texto}</span>
                </div>
              </li>
            ))}
          </ul>
        </div>
        <img
          src={`${IMG}/negocios.webp`}
          width={1000}
          height={747}
          alt="Dona de salão sorrindo enquanto confere a agenda do dia no tablet"
          loading="lazy"
          className="w-full rounded-2xl object-cover"
        />
      </div>
    </section>
  );
}

function Perguntas() {
  return (
    <section aria-labelledby="faq-titulo" className="mx-auto w-full max-w-3xl px-4 py-16">
      <h2 id="faq-titulo" className="titulo-secao">
        Perguntas frequentes
      </h2>
      <div className="mt-6 divide-y divide-border rounded-2xl border border-border bg-card">
        {PERGUNTAS.map((item) => (
          <details key={item.q} className="group p-5">
            <summary className="cursor-pointer list-none font-semibold marker:hidden any-pointer-coarse:flex any-pointer-coarse:min-h-11 any-pointer-coarse:items-center">
              <span className="flex w-full items-center justify-between gap-4">
                {item.q}
                <span
                  aria-hidden="true"
                  className="text-gold-ink transition-transform group-open:rotate-45"
                >
                  +
                </span>
              </span>
            </summary>
            <p className="mt-3 text-sm leading-relaxed text-muted-foreground">{item.a}</p>
          </details>
        ))}
      </div>
    </section>
  );
}

/*
 * Mural "Novidades da beleza": manchetes das revistas com link para a matéria
 * original (src/lib/conteudo/novidades.server.ts). Carrega depois da página (não atrasa o
 * topo) e some sozinho se as fontes estiverem fora do ar.
 */
function Novidades() {
  const { data } = useQuery({
    queryKey: ["novidades-beleza"],
    queryFn: () => listarNovidades(),
    staleTime: 30 * 60 * 1000,
  });
  if (!data?.length) return null;
  const formato = new Intl.DateTimeFormat("pt-BR", { day: "numeric", month: "short" });
  return (
    <section aria-labelledby="novidades-titulo" className="mx-auto w-full max-w-6xl px-4 pt-16">
      <h2 id="novidades-titulo" className="titulo-secao">
        O que está em alta na beleza
      </h2>
      <p className="mt-3 max-w-2xl text-muted-foreground">
        Manchetes das revistas, com link para a matéria completa no site de cada uma.
      </p>
      <ul className="mt-8 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {data.map((n) => (
          <li key={n.link}>
            <a
              href={n.link}
              target="_blank"
              rel="noopener noreferrer nofollow"
              className="flex h-full flex-col justify-between gap-3 rounded-2xl border border-border bg-card p-5 transition-colors hover:border-gold-ink"
            >
              <span className="font-semibold leading-snug">{n.titulo}</span>
              <span className="text-xs text-muted-foreground">
                {n.fonte}
                {n.publicadoEm ? `, ${formato.format(new Date(n.publicadoEm))}` : ""}
                <span className="sr-only"> (abre o site da revista em nova aba)</span>
              </span>
            </a>
          </li>
        ))}
      </ul>
    </section>
  );
}
