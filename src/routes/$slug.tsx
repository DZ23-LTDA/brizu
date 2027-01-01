import { lazy, Suspense, useCallback, useState } from "react";
import { createFileRoute, notFound } from "@tanstack/react-router";
import { AvisoAoCliente } from "@/components/comunicados/aviso-ao-cliente";
import { slugReservado } from "@/lib/loja/slugs-reservados";
import { nomesDosRamos, capaPadraoDaEmpresa } from "@/lib/loja/ramos";
import {
  CalendarDays,
  Clock3,
  CreditCard,
  MapPin,
  Megaphone,
  Navigation,
  Phone,
  ShieldCheck,
  Star,
} from "lucide-react";
import { contatosDaLoja } from "@/lib/loja/contato-loja";
import { PoliticaDaLoja } from "@/components/shop/politica-da-loja";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { ListaDeNoticias } from "@/components/shop/lista-de-noticias";
import { getNoticiasDaLoja } from "@/lib/loja/noticias.functions";
import type { Noticia } from "@/lib/loja/noticias";
import { cn } from "@/lib/utils";
import { VitrineCabecalho, VitrineRodape } from "@/components/vitrine/vitrine-isolada";
import { BarraDeAgendar } from "@/components/vitrine/barra-de-agendar";
import { PerfilIndisponivel } from "@/components/vitrine/perfil-indisponivel";
import { perfilIndisponivel } from "@/lib/marketplace/denuncia.functions";
import { ResponsiveImage } from "@/components/ui/responsive-image";
import { getPictureSources } from "@/lib/conteudo/picture-sources";
import {
  getBarberCatalogProfile,
  getVitrineDaLoja,
  type BarberCatalogProfile,
} from "@/lib/loja/barber-catalog.server";
import { formatOpeningDay, sortOpeningHours } from "@/lib/agenda/expediente/opening-hours";
import { jsonLdSeguro, seoMeta, siteOrigin } from "@/lib/conteudo/seo";
import { dadosEstruturadosDaLoja, imagemEstavelDaLoja } from "@/lib/conteudo/seo-loja";
import { LogoMarca } from "@/components/logo-marca";
import {
  ClubesDaLoja,
  PacotesDaLoja,
  PromocoesDaLoja,
  ComodidadesDaLoja,
  ContatoDaLoja,
  FidelidadeDaLoja,
  ProfissionaisDaLoja,
  ServicosDaLoja,
  TituloDaSecao,
} from "@/components/shop/secoes-da-loja";
import {
  lerVitrine,
  notaMedia,
  redesDaLoja,
  servicosDaLoja,
  telefoneParaExibir,
  type VitrineDaLoja,
} from "@/lib/loja/vitrine-loja";

/*
 * Rótulos das formas de pagamento. Os valores vêm de `shops.payment_methods`,
 * gravados pela tela de Configurações do próprio produto — os mesmos quatro
 * toggles (dinheiro, cartão de crédito, cartão de débito, PIX).
 */
const PAYMENT_LABELS: Record<string, string> = {
  dinheiro: "Dinheiro",
  cartao_credito: "Cartão de crédito",
  cartao_debito: "Cartão de débito",
  pix: "PIX",
};
/*
 * Avaliações fora do carregamento inicial: elas ficam no pé da página e leem
 * do navegador com o cliente do Supabase (~200 KB). Importadas direto, o
 * cliente entrava no preload da vitrine e disputava a banda com a foto do LCP.
 */
const ShopReviews = lazy(() =>
  import("@/components/shop/shop-reviews").then((m) => ({ default: m.ShopReviews })),
);

/** Foto que abre a vitrine (o LCP): a da loja ou a capa padrão do ramo. */
function fotoDaVitrine(profile: Pick<BarberCatalogProfile, "image_url" | "ramos">): string {
  return profile.image_url ?? capaPadraoDaEmpresa(profile.ramos);
}

/*
 * Endereço público da empresa: https://brizu.com.br/<slug> (link curto para
 * WhatsApp e redes). /barbearia/<slug> e /b/<slug> redirecionam para cá.
 * Páginas fixas do site têm prioridade sobre esta rota; nomes reservados
 * (src/lib/loja/slugs-reservados.ts) nunca viram empresa.
 */
export const Route = createFileRoute("/$slug")({
  loader: async ({ params }) => {
    if (slugReservado(params.slug)) throw notFound();
    // Endereço que nem pode ser de empresa (ex.: /arquivo.txt, maiúsculas):
    // é "não encontrado" (404), não erro do servidor (500).
    if (!/^[a-z0-9-]{1,160}$/.test(params.slug)) throw notFound();
    const profile = await getBarberCatalogProfile({ data: { slug: params.slug } });
    // Pré-cadastro aprovado mas ainda não publicado: 404 (nada de nome,
    // endereço, serviços ou foto assinada antes da publicação).
    if (!profile || profile.published !== true) {
      // escondido pela plataforma não é "não existe": a página diz que está indisponível
      if (await perfilIndisponivel({ data: { slug: params.slug } }).catch(() => false)) {
        return { indisponivel: true as const };
      }
      throw notFound();
    }
    // Fidelidade e clubes: função pública própria (só campos de vitrine). Se
    // falhar, a página sai sem essas seções.
    const vitrine = lerVitrine(
      await getVitrineDaLoja({ data: { slug: params.slug, profileId: profile.profile_id } }).catch(
        (erro: unknown) => {
          console.error("[vitrine-da-loja] loader falhou", {
            slug: params.slug,
            erro: erro instanceof Error ? erro.message : String(erro),
          });
          return null;
        },
      ),
    );
    // Notícias são acessório: se a leitura falhar, a página sai sem a seção.
    const noticias = profile.shop_id
      ? await getNoticiasDaLoja({ data: { shopId: profile.shop_id } }).catch((erro: unknown) => {
          console.error("[noticias-da-loja] loader falhou", {
            slug: params.slug,
            erro: erro instanceof Error ? erro.message : String(erro),
          });
          return [];
        })
      : [];
    return { ...profile, vitrine, noticias };
  },
  head: ({ loaderData, params }) => {
    if (loaderData && "indisponivel" in loaderData) {
      return {
        meta: [
          { title: "Perfil indisponível | Brizu" },
          { name: "robots", content: "noindex,nofollow" },
        ],
      };
    }
    const profile = loaderData as BarberCatalogProfile | undefined;
    const location = [profile?.neighborhood, profile?.city, profile?.state]
      .filter(Boolean)
      .join(", ");
    const title = profile
      ? `${profile.name}${location ? ` em ${location}` : ""} | Brizu`
      : "Página não encontrada | Brizu";
    const description = profile?.description
      ? profile.description.slice(0, 160)
      : `Consulte informações públicas de ${profile?.name ?? "este estabelecimento"}${location ? ` em ${location}` : ""}.`;
    // Tipo de negócio, endereço, mapa, horários, serviços com preço, redes e
    // "agendar": o que o Google e as IAs usam para mostrar a empresa.
    // Só para empresa publicada (a mesma regra da foto permanente).
    const publicada = profile?.published === true;
    const dados = profile && publicada ? dadosEstruturadosDaLoja(profile, siteOrigin()) : [];
    // Foto por endereço permanente (o link assinado vence em dias). Só quando a
    // foto existe de fato (mesma condição do endereço permanente).
    const temFoto = publicada && !!profile?.image_url;
    const imagem = temFoto ? imagemEstavelDaLoja(siteOrigin(), params.slug) : undefined;
    const seo = seoMeta({
      title,
      description,
      path: `/${params.slug}`,
      ...(imagem ? { image: imagem } : {}),
      noindex: !profile?.seo_indexable,
    });
    // A foto do topo é o LCP da vitrine. No <body> ela só é descoberta depois
    // do CSS embutido no HTML; o preload no <head> a pede junto com o começo do
    // documento. Só quando ela é servida como veio: com variantes AVIF/WebP o
    // navegador escolhe a fonte no <picture>, e o preload baixaria outra.
    // O href é o mesmo texto do src do <img> (sem recodificar): só assim o
    // navegador reaproveita o download do preload.
    const foto = profile ? fotoDaVitrine(profile) : null;
    const fontes = foto ? getPictureSources(foto) : null;
    const preloadDaFoto =
      foto && fontes && !fontes.avif && !fontes.webp
        ? [{ rel: "preload", as: "image", href: foto, fetchPriority: "high" as const }]
        : [];
    return {
      ...seo,
      links: [...seo.links, ...preloadDaFoto],
      scripts: dados.map((d) => ({ type: "application/ld+json", children: jsonLdSeguro(d) })),
    };
  },
  component: PaginaDoPerfil,
  // Vale para link de estabelecimento que não existe (ou não está publicado) e
  // para qualquer endereço digitado errado que caia aqui.
  // Quem cai aqui quase sempre veio de um link que uma loja divulgou: a saída é
  // conferir o link com a própria loja, nunca uma lista de outras lojas (G1).
  notFoundComponent: PaginaNaoEncontrada,
});

function PaginaNaoEncontrada() {
  const { slug } = Route.useParams();
  return (
    <div className="flex min-h-screen flex-col bg-background">
      <main className="grid flex-1 place-items-center p-6 text-center">
        <div className="max-w-md">
          <p className="text-6xl font-bold text-gold-ink">404</p>
          <h1 className="titulo-tela mt-3">Página não encontrada</h1>
          <p className="mt-2 text-muted-foreground">
            Não achamos nada neste endereço. Pode ser um link digitado errado ou um estabelecimento
            que não está publicado no Brizu. Confira o link com o estabelecimento.
          </p>
        </div>
      </main>
      <VitrineRodape slug={slug} />
    </div>
  );
}

/*
 * Título do cartão lateral. "Perfil verificado" só quando houve verificação de
 * posse: o ramo de pré-cadastro da projeção só dá VERIFIED com
 * ownership_verified_at. O ramo SHOP (empresa criada direto no Brizu) recebe
 * VERIFIED sempre, sem verificação nenhuma; lá o título diz o que é verdade.
 */
function tituloDoPerfil(profile: BarberCatalogProfile): string {
  if (profile.claim_state === "UNCLAIMED") return "Perfil ainda não reivindicado";
  if (profile.source_kind === "SHOP") return "Perfil mantido pelo estabelecimento";
  return profile.claim_state === "VERIFIED" ? "Perfil verificado" : "Perfil reivindicado";
}

type PerfilComVitrine = BarberCatalogProfile & {
  vitrine: VitrineDaLoja;
  noticias: Noticia[];
  professionals?: unknown;
  amenities?: unknown;
  social_links?: unknown;
};

function displayHour(value: unknown): string {
  if (typeof value === "string") return value;
  if (!value || typeof value !== "object") return "A confirmar";
  const record = value as Record<string, unknown>;
  if (record.closed === true) return "Fechado";
  const opens = record.opens_at ?? record.open ?? record.abre;
  const closes = record.closes_at ?? record.close ?? record.fecha;
  if (typeof opens === "string" && typeof closes === "string") return `${opens} – ${closes}`;
  return "A confirmar";
}

function PaginaDoPerfil() {
  const dados = Route.useLoaderData();
  if ("indisponivel" in dados) return <PerfilIndisponivel />;
  return <BarberCatalogProfilePage profile={dados as PerfilComVitrine} />;
}

function BarberCatalogProfilePage({ profile }: { profile: PerfilComVitrine }) {
  // Nota média e total: o mesmo cálculo que o ShopReviews já faz com as
  // avaliações públicas; aparece no topo quando houver pelo menos uma.
  // A nota guarda de qual loja veio: ao navegar de uma loja para outra sem
  // recarregar, a nota da anterior não aparece na nova.
  const [notaGuardada, setNotaGuardada] = useState<{
    shopId: string;
    average: number;
    total: number;
  } | null>(null);
  const shopId = profile.shop_id;
  const guardarNota = useCallback(
    (dados: { average: number; total: number }) => {
      if (shopId) setNotaGuardada({ shopId, ...dados });
    },
    [shopId],
  );
  const nota = notaGuardada && notaGuardada.shopId === shopId ? notaGuardada : null;
  const location = [profile.address, profile.neighborhood, profile.city, profile.state]
    .filter(Boolean)
    .join(" — ");
  const servicos = servicosDaLoja(profile.services);
  const telefone = telefoneParaExibir(profile.phone);
  const redes = redesDaLoja(profile);
  const hours = sortOpeningHours(profile.opening_hours ?? {}).slice(0, 7);
  const unclaimed = profile.claim_state === "UNCLAIMED";
  // o mesmo sim ou não do botão do cartão vale para a barra do pé, no celular
  const podeAgendar = !unclaimed && Boolean(profile.booking_enabled && profile.shop_id);
  const contato = contatosDaLoja(profile);

  return (
    <div
      className={cn(
        "group/vitrine flex min-h-screen flex-col bg-background",
        // a barra do pé (72 px) fica por cima do que rola: o foco do teclado e o
        // alvo de uma âncora param acima dela, nunca escondidos (WCAG 2.4.11)
        podeAgendar && "max-lg:[html:has(&)]:scroll-pb-24",
      )}
    >
      {/* vitrine isolada (G1): só a identidade desta loja, sem navegação do diretório */}
      <VitrineCabecalho
        loja={{
          nome: profile.name,
          // a foto da loja (logo ou capa) já abre a página logo abaixo
          whatsapp: contato.whatsapp,
          telefone: contato.telefone,
        }}
      />
      <main className="mx-auto w-full max-w-6xl flex-1 px-4 pb-14 pt-8 sm:pt-10">
        <AvisoAoCliente slug={profile.slug} />
        <section className="grid gap-8 sm:grid-cols-[280px_minmax(0,1fr)] lg:grid-cols-[280px_minmax(0,1fr)_360px]">
          {/* A caixa tem proporção fixa antes de a foto chegar: com width/height de
              560x560 e altura automática, o navegador reservava um quadrado e, quando
              a capa retrato carregava, ela crescia ~90 px e empurrava o nome e o
              endereço (CLS 0,039 no celular, run 51184431085 e os A/B do
              medir-desempenho). A capa padrão (600x745) vai em 4:5; a foto própria,
              de proporção desconhecida, num quadrado, a reserva de antes, recortada.
              De sm (640 px) a lg a foto fica numa coluna de 280 px, ao lado do nome e do cartão
              (row-span-2): em coluna única a capa tomava 920 px a 768 px de largura e a
              primeira tela do tablet era só a foto, sem nome nem ação. */}
          <ResponsiveImage
            src={fotoDaVitrine(profile)}
            alt={profile.image_url ? `Foto de ${profile.name}` : ""}
            width={profile.image_url ? 560 : 600}
            height={profile.image_url ? 560 : 750}
            priority
            // o item da grade é o <picture> (ou o aviso, se a foto falhar): o row-span vai nos dois
            pictureClassName="sm:row-span-2 lg:row-span-1"
            className={cn(
              "min-h-72 w-full border border-border object-cover sm:row-span-2 lg:row-span-1",
              profile.image_url ? "aspect-square" : "aspect-[4/5]",
            )}
          />

          <div className="min-w-0 py-2">
            <h1 className="titulo-pagina [overflow-wrap:anywhere]">{profile.name}</h1>
            {nomesDosRamos(profile.ramos) ? (
              <p className="mt-3 text-sm font-semibold text-gold-ink">
                {nomesDosRamos(profile.ramos)}
              </p>
            ) : null}
            {nota && nota.total > 0 ? (
              <a
                href="#avaliar"
                className="mt-4 inline-flex items-center gap-1.5 text-sm font-semibold hover:underline any-pointer-coarse:min-h-11"
              >
                <Star
                  className="h-4 w-4 fill-nivel-ouro text-nivel-ouro-contorno"
                  aria-hidden="true"
                />
                <span>
                  {notaMedia(nota.average)}
                  <span className="sr-only"> de 5</span>
                </span>
                <span className="font-normal text-muted-foreground">
                  ({nota.total === 1 ? "1 avaliação" : `${nota.total} avaliações`})
                </span>
              </a>
            ) : null}
            {location ? (
              <p className="mt-5 flex items-start gap-2 text-muted-foreground">
                <MapPin className="mt-0.5 h-5 w-5 shrink-0" aria-hidden="true" />
                <span className="min-w-0 [overflow-wrap:anywhere]">{location}</span>
              </p>
            ) : null}
            {profile.description ? (
              <p className="mt-7 border-t border-border pt-6 leading-7 text-foreground/85 [overflow-wrap:anywhere]">
                {profile.description}
              </p>
            ) : null}
          </div>

          <Card className="self-start p-6 text-center shadow-none">
            {unclaimed ? null : (
              // aviso de confiança: é apoio, não título. Quem lidera o cartão é a ação.
              <p className="nota flex items-center justify-center gap-2 text-muted-foreground">
                <ShieldCheck className="h-4 w-4 shrink-0 text-gold-ink" aria-hidden="true" />
                {tituloDoPerfil(profile)}
              </p>
            )}
            {unclaimed ? (
              <>
                <ShieldCheck className="mx-auto h-8 w-8 text-gold-ink" aria-hidden="true" />
                <h2 className="titulo-subsecao mt-3">{tituloDoPerfil(profile)}</h2>
                <p className="mt-3 text-sm leading-6 text-muted-foreground">
                  As informações exibidas foram aprovadas para publicação e podem ser atualizadas
                  pelo proprietário.
                </p>
                <Button
                  asChild
                  className="mt-6 w-full bg-gold text-gold-foreground hover:bg-gold/90"
                >
                  <a href={`/reivindicar/${profile.slug}`}>
                    Este negócio é seu? Reivindicar perfil
                  </a>
                </Button>
                <a
                  href={`/remover/${profile.slug}`}
                  className="mt-3 inline-block text-sm text-muted-foreground underline hover:text-foreground any-pointer-coarse:py-3"
                >
                  Remover este estabelecimento
                </a>
              </>
            ) : podeAgendar ? (
              // abaixo de lg quem agenda é a barra do pé: dois links iguais confundem o leitor
              // de tela. Em tela muito baixa a barra não aparece, e este volta.
              <Button
                asChild
                className="mt-4 hidden w-full bg-gold text-gold-foreground hover:bg-gold/90 lg:inline-flex [@media(max-height:400px)]:inline-flex"
              >
                <a href={`/agendar/${profile.slug}`}>
                  <CalendarDays className="mr-2 h-4 w-4" aria-hidden="true" /> Agendar agora
                </a>
              </Button>
            ) : (
              <ContatoDireto profile={profile} />
            )}
          </Card>
        </section>

        {profile.noticias.length > 0 ? (
          <section className="mt-10 border-t border-border pt-8">
            <TituloDaSecao icone={Megaphone}>Novidades</TituloDaSecao>
            <div className="mt-4">
              <ListaDeNoticias noticias={profile.noticias} />
            </div>
          </section>
        ) : null}

        <section className="mt-10 grid gap-8 border-t border-border pt-8 md:grid-cols-2">
          <ServicosDaLoja servicos={servicos} />
          <div>
            <TituloDaSecao icone={Clock3}>Horário de atendimento</TituloDaSecao>
            {hours.length ? (
              <dl className="mt-4 divide-y divide-border border-y border-border text-sm">
                {hours.map(([day, value]) => (
                  <div key={day} className="flex justify-between gap-4 py-3">
                    <dt className="font-medium">{formatOpeningDay(day)}</dt>
                    <dd className="text-muted-foreground">{displayHour(value)}</dd>
                  </div>
                ))}
              </dl>
            ) : (
              <p className="mt-4 text-sm text-muted-foreground">Horários não informados.</p>
            )}
            {profile.dias_especiais_incertos ? (
              <p className="mt-4 text-sm text-muted-foreground">
                Não foi possível conferir se há datas com horário diferente. Ao agendar, só aparecem
                os horários que existem.
              </p>
            ) : null}
            {profile.dias_especiais?.length ? (
              <>
                <h3 className="titulo-item mt-5">Datas com horário diferente</h3>
                <dl className="mt-2 divide-y divide-border border-y border-border text-sm">
                  {profile.dias_especiais.map((d) => (
                    <div key={d.dia} className="flex justify-between gap-4 py-3">
                      <dt className="font-medium">{`${d.dia.slice(8, 10)}/${d.dia.slice(5, 7)}`}</dt>
                      <dd className="text-muted-foreground">{`${d.abre} – ${d.fecha}`}</dd>
                    </div>
                  ))}
                </dl>
              </>
            ) : null}
          </div>
          {/*
            FORMAS DE PAGAMENTO — o dono marca, o cliente vê.

            O campo já chegava aqui: `barber_catalog_profiles_scoped` tem a coluna
            `payment_methods` (conferido em information_schema: 30 colunas) e o
            handler usa `.select("*")`. O que faltava era declarar no tipo e
            desenhar — então a dona marcava "Dinheiro" em Configurações →
            Contato & Endereço → "Informações no Perfil Público", salvava, o banco
            gravava, e esta página não mostrava nada.

            É a mesma família do #126: o dado existe e a superfície que a pessoa vê
            não o mostra. A página antiga (`b.$shopSlug.tsx`, hoje só um 301 para
            cá) tinha este bloco; esta, que a substituiu, perdeu.
          */}
          {profile.payment_methods && profile.payment_methods.length > 0 && (
            <div>
              <TituloDaSecao icone={CreditCard}>Formas de pagamento</TituloDaSecao>
              <ul className="mt-4 flex flex-wrap gap-2 text-sm">
                {profile.payment_methods.map((m) => (
                  <li key={m} className="rounded-full border border-border px-3 py-1.5">
                    {PAYMENT_LABELS[m] ?? m}
                  </li>
                ))}
              </ul>
            </div>
          )}
          {podeAgendar ? <PoliticaDaLoja slug={profile.slug} variante="secao" /> : null}
          <ComodidadesDaLoja comodidades={profile.amenities} />
          <ContatoDaLoja telefone={telefone} redes={redes} />
        </section>

        <ProfissionaisDaLoja profissionais={profile.professionals} />
        <PromocoesDaLoja promocoes={profile.vitrine.promocoes} />
        <FidelidadeDaLoja recompensas={profile.vitrine.recompensas} />
        <ClubesDaLoja planos={profile.vitrine.planos} />
        <PacotesDaLoja pacotes={profile.vitrine.pacotes} />

        {profile.shop_id && (
          // âncora do link do pedido de avaliação (`/<loja>#avaliar`); antes o
          // formulário só existia na rota antiga /b/<loja>, que apenas redireciona
          <section id="avaliar" className="mt-10 scroll-mt-24 border-t border-border pt-8">
            <TituloDaSecao icone={Star}>Avaliações</TituloDaSecao>
            <div className="mt-4">
              <Suspense
                fallback={<p className="text-sm text-muted-foreground">Carregando avaliações…</p>}
              >
                <ShopReviews
                  shopId={profile.shop_id}
                  onAggregateChange={guardarNota}
                  voltaParaAvaliar={`/${profile.slug}#avaliar`}
                />
              </Suspense>
            </div>
          </section>
        )}

        <section
          className={cn(
            "mt-10 grid gap-6 border border-border p-5 text-sm",
            unclaimed && "md:grid-cols-2",
          )}
        >
          {/* o aviso de "perfil não reivindicado" é só de perfil não reivindicado: uma loja que
              agenda pelo Brizu é reivindicada e não pode ler que talvez nem use o sistema */}
          {unclaimed ? (
            <div>
              <h2 className="titulo-cartao">Sobre as informações desta página</h2>
              <p className="mt-2 leading-6 text-muted-foreground">
                Exibimos somente dados aprovados na revisão de origem e proveniência. Um perfil não
                reivindicado não significa que o estabelecimento usa o sistema Brizu.
              </p>
            </div>
          ) : null}
          <div>
            <h2 className="titulo-cartao">Encontrou algo incorreto?</h2>
            <a
              // loja: o /contato abre com a identidade desta loja, sem o diretório (R086)
              href={`/contato?assunto=${encodeURIComponent(`Correção ou remoção: ${profile.slug}`)}&loja=${encodeURIComponent(profile.slug)}`}
              className="mt-2 inline-block font-bold text-gold-ink hover:underline any-pointer-coarse:inline-flex any-pointer-coarse:min-h-11 any-pointer-coarse:items-center"
            >
              Solicitar correção ou remoção de informações
            </a>
            <a
              href={`/${profile.slug}/denunciar`}
              className="mt-2 block w-fit text-muted-foreground underline hover:text-foreground any-pointer-coarse:flex any-pointer-coarse:min-h-11 any-pointer-coarse:items-center"
            >
              Denunciar este perfil
            </a>
          </div>
        </section>
      </main>
      <VitrineRodape slug={profile.slug} />
      {podeAgendar ? <BarraDeAgendar slug={profile.slug} /> : null}
    </div>
  );
}

/**
 * Sem agendamento online (perfil Vitrine ou agenda desligada): o cliente fala
 * direto com o estabelecimento — WhatsApp, ligação ou rota no mapa.
 */
function ContatoDireto({ profile }: { profile: BarberCatalogProfile }) {
  const contato = contatosDaLoja(profile);
  if (!contato.whatsapp && !contato.telefone && !contato.rota) {
    return (
      <p className="mt-3 text-sm leading-6 text-muted-foreground">
        O agendamento online está indisponível no momento.
      </p>
    );
  }
  return (
    <div className="mt-4 space-y-3">
      <p className="text-sm leading-6 text-muted-foreground">
        O agendamento online está indisponível no momento. Fale direto com o estabelecimento para
        marcar seu horário:
      </p>
      {contato.whatsapp ? (
        <Button asChild className="w-full bg-gold text-gold-foreground hover:bg-gold/90">
          <a href={contato.whatsapp} target="_blank" rel="noopener noreferrer">
            <LogoMarca marca="whatsapp" className="mr-2" /> Chamar no WhatsApp
            <span className="sr-only"> (abre em nova aba)</span>
          </a>
        </Button>
      ) : null}
      {contato.telefone ? (
        <Button asChild variant="outline" className="w-full">
          <a href={contato.telefone}>
            <Phone className="mr-2 h-4 w-4" aria-hidden="true" /> Ligar
          </a>
        </Button>
      ) : null}
      {contato.rota ? (
        <Button asChild variant="outline" className="w-full">
          <a href={contato.rota} target="_blank" rel="noopener noreferrer">
            <Navigation className="mr-2 h-4 w-4" aria-hidden="true" /> Como chegar
            <span className="sr-only"> (abre em nova aba)</span>
          </a>
        </Button>
      ) : null}
    </div>
  );
}
