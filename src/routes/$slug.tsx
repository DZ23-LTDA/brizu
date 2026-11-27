import { createFileRoute, notFound } from "@tanstack/react-router";
import { slugReservado } from "@/lib/slugs-reservados";
import { nomesDosRamos, capaPadraoDaEmpresa } from "@/lib/ramos";
import {
  CalendarDays,
  Clock3,
  CreditCard,
  MapPin,
  MessageCircle,
  Navigation,
  Phone,
  Scissors,
  ShieldCheck,
} from "lucide-react";
import { contatosDaLoja } from "@/lib/contato-loja";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { PublicFooter } from "@/components/public/public-footer";
import { PublicHeader } from "@/components/public/public-header";
import { ResponsiveImage } from "@/components/ui/responsive-image";
import { getBarberCatalogProfile, type BarberCatalogProfile } from "@/lib/barber-catalog.server";
import { formatOpeningDay, sortOpeningHours } from "@/lib/opening-hours";
import { jsonLdSeguro, seoMeta, siteOrigin } from "@/lib/seo";
import { dadosEstruturadosDaLoja, imagemEstavelDaLoja } from "@/lib/seo-loja";
import { LogoMarca } from "@/components/logo-marca";
import { ShopReviews } from "@/components/shop/shop-reviews";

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
 * Endereço público da empresa: https://brizu.com.br/<slug> (link curto para
 * WhatsApp e redes). /barbearia/<slug> e /b/<slug> redirecionam para cá.
 * Páginas fixas do site têm prioridade sobre esta rota; nomes reservados
 * (src/lib/slugs-reservados.ts) nunca viram empresa.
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
    if (!profile || profile.published !== true) throw notFound();
    return profile;
  },
  head: ({ loaderData, params }) => {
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
    return {
      ...seoMeta({
        title,
        description,
        path: `/${params.slug}`,
        ...(imagem ? { image: imagem } : {}),
        noindex: !profile?.seo_indexable,
      }),
      scripts: dados.map((d) => ({ type: "application/ld+json", children: jsonLdSeguro(d) })),
    };
  },
  component: BarberCatalogProfilePage,
  // Vale para link de estabelecimento que não existe (ou não está publicado) e
  // para qualquer endereço digitado errado que caia aqui.
  notFoundComponent: () => (
    <main className="grid min-h-screen place-items-center p-6 text-center">
      <div className="max-w-md">
        <p className="text-6xl font-black text-gold-ink">404</p>
        <h1 className="mt-3 font-display text-3xl font-black uppercase">Página não encontrada</h1>
        <p className="mt-2 text-muted-foreground">
          Não achamos nada neste endereço. Pode ser um link digitado errado ou um estabelecimento
          que não está publicado no Brizu.
        </p>
        <div className="mt-6 flex flex-col justify-center gap-3 sm:flex-row">
          <Button asChild>
            <a href="/sou-cliente">Buscar estabelecimentos</a>
          </Button>
          <Button asChild variant="outline">
            <a href="/">Ir para o início</a>
          </Button>
        </div>
      </div>
    </main>
  ),
});

function serviceName(service: BarberCatalogProfile["services"][number]) {
  return service.nome ?? service.name ?? "Serviço";
}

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

function BarberCatalogProfilePage() {
  const profile = Route.useLoaderData() as BarberCatalogProfile;
  const location = [profile.address, profile.neighborhood, profile.city, profile.state]
    .filter(Boolean)
    .join(" — ");
  const services = Array.isArray(profile.services) ? profile.services.slice(0, 16) : [];
  const hours = sortOpeningHours(profile.opening_hours ?? {}).slice(0, 7);
  const unclaimed = profile.claim_state === "UNCLAIMED";

  return (
    <div className="flex min-h-screen flex-col bg-background">
      <PublicHeader />
      <main className="mx-auto w-full max-w-6xl flex-1 px-4 pb-14 pt-36 sm:pt-40">
        <nav aria-label="Breadcrumb" className="mb-8 text-sm text-muted-foreground">
          <a href="/sou-cliente" className="font-medium text-gold-ink hover:underline">
            Estabelecimentos
          </a>{" "}
          <span aria-hidden="true">/</span> <span>{profile.name}</span>
        </nav>

        <section className="grid gap-8 lg:grid-cols-[280px_minmax(0,1fr)_360px]">
          <ResponsiveImage
            src={profile.image_url ?? capaPadraoDaEmpresa(profile.ramos)}
            alt={profile.image_url ? `Foto de ${profile.name}` : ""}
            width={560}
            height={560}
            priority
            className="min-h-72 w-full border border-border object-cover"
          />

          <div className="min-w-0 py-2">
            <h1 className="font-display text-4xl font-black uppercase tracking-tighter sm:text-5xl">
              {profile.name}
            </h1>
            {nomesDosRamos(profile.ramos) ? (
              <p className="mt-3 text-sm font-semibold text-gold-ink">
                {nomesDosRamos(profile.ramos)}
              </p>
            ) : null}
            {location ? (
              <p className="mt-5 flex items-start gap-2 text-muted-foreground">
                <MapPin className="mt-0.5 h-5 w-5 shrink-0" aria-hidden="true" />
                {location}
              </p>
            ) : null}
            {profile.description ? (
              <p className="mt-7 border-t border-border pt-6 leading-7 text-foreground/85">
                {profile.description}
              </p>
            ) : null}
          </div>

          <Card className="self-start p-6 text-center shadow-none">
            <ShieldCheck className="mx-auto h-10 w-10 text-gold-ink" aria-hidden="true" />
            <h2 className="mt-4 font-display text-2xl font-black uppercase tracking-tight">
              {unclaimed
                ? "Perfil ainda não reivindicado"
                : profile.claim_state === "VERIFIED"
                  ? "Perfil verificado"
                  : "Perfil reivindicado"}
            </h2>
            {unclaimed ? (
              <>
                <p className="mt-3 text-sm leading-6 text-muted-foreground">
                  As informações exibidas foram aprovadas para publicação e podem ser atualizadas
                  pelo proprietário.
                </p>
                <Button
                  asChild
                  className="mt-6 w-full bg-gold text-gold-foreground hover:bg-gold/90"
                >
                  <a href={`/reivindicar/${profile.slug}`}>
                    Esta barbearia é sua? Reivindicar perfil
                  </a>
                </Button>
              </>
            ) : profile.booking_enabled && profile.shop_id ? (
              <Button asChild className="mt-6 w-full bg-gold text-gold-foreground hover:bg-gold/90">
                <a href={`/agendar/${profile.slug}`}>
                  <CalendarDays className="mr-2 h-4 w-4" aria-hidden="true" /> Agendar agora
                </a>
              </Button>
            ) : (
              <ContatoDireto profile={profile} />
            )}
          </Card>
        </section>

        <section className="mt-10 grid gap-8 border-t border-border pt-8 md:grid-cols-2">
          <div>
            <h2 className="flex items-center gap-2 font-display text-2xl font-black uppercase">
              <Scissors className="h-5 w-5 text-gold-ink" aria-hidden="true" /> Serviços
            </h2>
            {services.length ? (
              <ul className="mt-4 divide-y divide-border border-y border-border">
                {services.map((service, index) => (
                  <li key={`${serviceName(service)}-${index}`} className="py-3 text-sm font-medium">
                    {serviceName(service)}
                  </li>
                ))}
              </ul>
            ) : (
              <p className="mt-4 text-sm text-muted-foreground">Serviços não informados.</p>
            )}
          </div>
          <div>
            <h2 className="flex items-center gap-2 font-display text-2xl font-black uppercase">
              <Clock3 className="h-5 w-5 text-gold-ink" aria-hidden="true" /> Horário de atendimento
            </h2>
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
              <h2 className="flex items-center gap-2 font-display text-2xl font-black uppercase">
                <CreditCard className="h-5 w-5 text-gold-ink" aria-hidden="true" /> Formas de
                pagamento
              </h2>
              <ul className="mt-4 flex flex-wrap gap-2 text-sm">
                {profile.payment_methods.map((m) => (
                  <li key={m} className="rounded-full border border-border px-3 py-1.5">
                    {PAYMENT_LABELS[m] ?? m}
                  </li>
                ))}
              </ul>
            </div>
          )}
        </section>

        {profile.shop_id && (
          // âncora do link do pedido de avaliação (`/<loja>#avaliar`); antes o
          // formulário só existia na rota antiga /b/<loja>, que apenas redireciona
          <section id="avaliar" className="mt-10 scroll-mt-24 border-t border-border pt-8">
            <h2 className="text-xl font-bold">Avaliações</h2>
            <div className="mt-4">
              <ShopReviews shopId={profile.shop_id} />
            </div>
          </section>
        )}

        <section className="mt-10 grid gap-6 border border-border p-5 text-sm md:grid-cols-2">
          <div>
            <h2 className="font-bold">Sobre as informações desta página</h2>
            <p className="mt-2 leading-6 text-muted-foreground">
              Exibimos somente dados aprovados na revisão de origem e proveniência. Um perfil não
              reivindicado não significa que o estabelecimento usa o sistema Brizu.
            </p>
          </div>
          <div>
            <h2 className="font-bold">Encontrou algo incorreto?</h2>
            <a
              href={`/contato?assunto=${encodeURIComponent(`Correção ou remoção: ${profile.slug}`)}`}
              className="mt-2 inline-block font-bold text-gold-ink hover:underline"
            >
              Solicitar correção ou remoção de informações
            </a>
          </div>
        </section>
      </main>
      <PublicFooter />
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
        Este estabelecimento ainda não recebe agendamentos online pelo Brizu.
      </p>
    );
  }
  return (
    <div className="mt-4 space-y-3">
      <p className="text-sm leading-6 text-muted-foreground">
        Fale direto com o estabelecimento para marcar seu horário:
      </p>
      {contato.whatsapp ? (
        <Button asChild className="w-full bg-gold text-gold-foreground hover:bg-gold/90">
          <a href={contato.whatsapp} target="_blank" rel="noopener noreferrer">
            <LogoMarca marca="whatsapp" className="mr-2" /> Chamar no WhatsApp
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
          </a>
        </Button>
      ) : null}
    </div>
  );
}
