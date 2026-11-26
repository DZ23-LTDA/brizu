import { jsonLdSeguro } from "@/lib/seo";
import { createFileRoute, Link, notFound, redirect } from "@tanstack/react-router";
import {
  getShopLogo,
  getShopBanner,
  getBarberAvatar,
  handleShopLogoError,
  handleShopBannerError,
  handleBarberAvatarError,
} from "@/lib/default-images";
import { ResponsiveImage } from "@/components/ui/responsive-image";
import { useEffect, useState } from "react";
import {
  Scissors,
  MapPin,
  Heart,
  Phone,
  Copy,
  Instagram,
  Globe,
  MessageCircle,
  Star,
  Loader2,
  Share2,
  Navigation,
  Facebook,
  Music2,
  CreditCard,
} from "lucide-react";
import { toast } from "sonner";

import { supabase } from "@/integrations/supabase/client";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { formatPhone, formatMoney } from "@/lib/format";
import { ShopGallery } from "@/components/shop/shop-gallery";
import { ShopReviews } from "@/components/shop/shop-reviews";
import { ShopKPIs } from "@/components/shop/shop-kpis";
import { ShopAmenities } from "@/components/shop/shop-amenities";
import type { AmenitiesMap } from "@/components/shop/amenity-defs";
import { ShopPortfolio } from "@/components/shop/shop-portfolio";
import { OsmMap } from "@/components/shop/osm-map";
import { PublicHeader } from "@/components/public/public-header";
import { PublicFooter } from "@/components/public/public-footer";
import { trackMarketplaceEvent } from "@/lib/marketplace-analytics";
import { resolveShopAssetsForRows } from "@/lib/shop-asset-url.functions";
import { ramosDaEmpresa } from "@/lib/ramos";
import { LogoMarca } from "@/components/logo-marca";

type Shop = {
  id: string;
  slug: string;
  name: string;
  logo_url: string | null;
  cover_url: string | null;
  address: string | null;
  city: string | null;
  state: string | null;
  zip: string | null;
  phone: string | null;
  email: string | null;
  instagram_url: string | null;
  facebook_url: string | null;
  tiktok_url: string | null;
  website_url: string | null;
  latitude: number | null;
  longitude: number | null;
  amenities: AmenitiesMap | null;
  business_type: string | null;
  ramos?: string[] | null;
  payment_methods: string[] | null;
};

const PAYMENT_METHOD_LABELS: Record<string, string> = {
  dinheiro: "Dinheiro",
  cartao_credito: "Cartão de Crédito",
  cartao_debito: "Cartão de Débito",
  pix: "PIX",
};

type Service = {
  id: string;
  name: string;
  price: number;
  duration_minutes: number;
  category: string | null;
  bookings_count?: number;
};

type Professional = {
  id: string;
  name: string;
  photo_url: string | null;
  specialty?: string | null;
  bookings_count?: number;
};

type BusinessHour = {
  weekday: number;
  opens_at: string | null;
  closes_at: string | null;
  closed: boolean;
};

const WEEKDAYS = [
  "Domingo",
  "Segunda-Feira",
  "Terça-Feira",
  "Quarta-Feira",
  "Quinta-Feira",
  "Sexta-Feira",
  "Sábado",
];

export const Route = createFileRoute("/b/$shopSlug")({
  beforeLoad: ({ params }) => {
    throw redirect({
      to: "/$slug",
      params: { slug: params.shopSlug },
      statusCode: 301,
    });
  },
  head: ({
    params,
    loaderData,
  }: {
    params: { shopSlug: string };
    loaderData?: Shop & {
      _stats?: { avg_rating: number; reviews_count: number };
      _kpi?: {
        years_in_business: number;
        clients_served: number;
        appointments_completed: number;
        active_professionals: number;
      } | null;
    };
  }) => {
    const url = `https://brizu.com.br/b/${params.shopSlug}`;
    const name = loaderData?.name ?? params.shopSlug;
    const where = [loaderData?.city, loaderData?.state].filter(Boolean).join(" · ");
    const title = `${name}${where ? " — " + where : ""} | Agende online`;
    const desc = `${name}: veja serviços, profissionais, avaliações e agende seu horário online${where ? " em " + where : ""}.`;
    const stats = loaderData?._stats;
    const kpi = loaderData?._kpi;
    const image = loaderData ? getShopBanner(loaderData) : undefined;
    const localBusinessLd: Record<string, unknown> = {
      "@context": "https://schema.org",
      "@type": "BarberShop",
      name,
      url,
      image,
      telephone: loaderData?.phone ?? undefined,
      priceRange: "$$",
      address: loaderData?.address
        ? {
            "@type": "PostalAddress",
            streetAddress: loaderData.address,
            addressLocality: loaderData.city ?? undefined,
            addressRegion: loaderData.state ?? undefined,
            postalCode: loaderData.zip ?? undefined,
            addressCountry: "BR",
          }
        : undefined,
      geo:
        loaderData?.latitude && loaderData?.longitude
          ? {
              "@type": "GeoCoordinates",
              latitude: loaderData.latitude,
              longitude: loaderData.longitude,
            }
          : undefined,
    };
    if (stats && stats.reviews_count > 0) {
      localBusinessLd.aggregateRating = {
        "@type": "AggregateRating",
        ratingValue: Number(stats.avg_rating).toFixed(1),
        reviewCount: stats.reviews_count,
        bestRating: 5,
        worstRating: 1,
      };
    }
    const faqLd = {
      "@context": "https://schema.org",
      "@type": "FAQPage",
      mainEntity: [
        {
          "@type": "Question",
          name: `Como agendar um horário na ${name}?`,
          acceptedAnswer: {
            "@type": "Answer",
            text: `Acesse ${url} e clique em "Agendar agora" para escolher serviço, profissional e horário online.`,
          },
        },
        {
          "@type": "Question",
          name: `Onde fica a ${name}?`,
          acceptedAnswer: {
            "@type": "Answer",
            text: loaderData?.address
              ? `${loaderData.address}${where ? ", " + where : ""}.`
              : `Consulte o endereço completo em ${url}.`,
          },
        },
        ...(kpi && kpi.years_in_business > 0
          ? [
              {
                "@type": "Question",
                name: `Há quanto tempo a ${name} está no mercado?`,
                acceptedAnswer: {
                  "@type": "Answer",
                  text: `${kpi.years_in_business} ${kpi.years_in_business === 1 ? "ano" : "anos"} de mercado, com ${kpi.appointments_completed.toLocaleString("pt-BR")} atendimentos realizados.`,
                },
              },
            ]
          : []),
      ],
    };
    return {
      meta: [
        { title },
        { name: "description", content: desc },
        { property: "og:title", content: title },
        { property: "og:description", content: desc },
        { property: "og:type", content: "website" },
        { property: "og:url", content: url },
        ...(image ? [{ property: "og:image", content: image }] : []),
        ...(image ? [{ name: "twitter:image", content: image }] : []),
        { name: "twitter:card", content: "summary_large_image" },
      ],
      links: [{ rel: "canonical", href: url }],
      scripts: loaderData
        ? [
            { type: "application/ld+json", children: jsonLdSeguro(localBusinessLd) },
            { type: "application/ld+json", children: jsonLdSeguro(faqLd) },
          ]
        : [],
    };
  },
  loader: async ({ params }) => {
    const { data } = (await supabase
      .from("marketplace_shops" as never)
      .select(
        "id,slug,name,logo_url,cover_url,address,city,state,zip,phone,instagram_url,facebook_url,tiktok_url,website_url,latitude,longitude,amenities,business_type,payment_methods,ramos",
      )
      .eq("slug", params.shopSlug)
      .maybeSingle()) as { data: Shop | null };
    if (!data) throw notFound();
    const [resolved] = await resolveShopAssetsForRows([data]);
    const shopOut = resolved as Shop;
    // Enriquecimento SEO: agregação de avaliações + KPIs públicos
    const [statsRes, kpiRes] = await Promise.all([
      supabase
        .from("marketplace_shop_stats" as never)
        .select("avg_rating,reviews_count")
        .eq("shop_id", shopOut.id)
        .maybeSingle() as unknown as Promise<{
        data: { avg_rating: number; reviews_count: number } | null;
      }>,
      supabase
        .from("shop_public_kpis" as never)
        .select("years_in_business,clients_served,appointments_completed,active_professionals")
        .eq("shop_id", shopOut.id)
        .maybeSingle() as unknown as Promise<{
        data: {
          years_in_business: number;
          clients_served: number;
          appointments_completed: number;
          active_professionals: number;
        } | null;
      }>,
    ]);
    return {
      ...shopOut,
      _stats: statsRes.data ?? { avg_rating: 0, reviews_count: 0 },
      _kpi: kpiRes.data ?? null,
    } as Shop & {
      _stats: { avg_rating: number; reviews_count: number };
      _kpi: {
        years_in_business: number;
        clients_served: number;
        appointments_completed: number;
        active_professionals: number;
      } | null;
    };
  },
  errorComponent: ({ error }) => (
    <div className="p-12 text-center text-sm text-muted-foreground">
      {error instanceof Error ? error.message : "Não foi possível carregar esta empresa."}
    </div>
  ),
  notFoundComponent: () => (
    <div className="min-h-screen grid place-items-center p-6">
      <div className="text-center space-y-3">
        <h1 className="text-xl font-semibold">Empresa não encontrada</h1>
        <Button asChild>
          <Link to="/sou-cliente">Voltar para a busca</Link>
        </Button>
      </div>
    </div>
  ),
  component: ShopProfilePage,
});

function ShopProfilePage() {
  const shop = Route.useLoaderData();
  const [services, setServices] = useState<Service[]>([]);
  const [professionals, setProfessionals] = useState<Professional[]>([]);
  const [hours, setHours] = useState<BusinessHour[]>([]);
  const [loading, setLoading] = useState(true);
  const [aggregate, setAggregate] = useState<{ average: number; total: number }>({
    average: 0,
    total: 0,
  });

  const [todaySlots, setTodaySlots] = useState<string[]>([]);

  useEffect(() => {
    (async () => {
      const todayISO = new Date().toISOString().slice(0, 10);
      const [svcRes, profRes, hoursRes, statsRes, topSvcRes, topProfRes] = await Promise.all([
        supabase
          .from("public_services" as never)
          .select("id,name,price,duration_minutes,category")
          .eq("shop_id", shop.id)
          .eq("active", true)
          .order("name"),
        supabase
          .from("public_professionals" as never)
          .select("id,name,photo_url,specialty")
          .eq("shop_id", shop.id)
          .eq("active", true)
          .order("name"),
        supabase
          .from("business_hours")
          .select("weekday,opens_at,closes_at,closed")
          .eq("shop_id", shop.id)
          .order("weekday"),
        supabase
          .from("marketplace_shop_stats" as never)
          .select("avg_rating,reviews_count")
          .eq("shop_id", shop.id)
          .maybeSingle() as unknown as Promise<{
          data: { avg_rating: number; reviews_count: number } | null;
        }>,
        supabase
          .from("marketplace_top_services" as never)
          .select("service_id,bookings_count")
          .eq("shop_id", shop.id) as unknown as Promise<{
          data: { service_id: string; bookings_count: number }[] | null;
        }>,
        supabase
          .from("marketplace_top_professionals" as never)
          .select("professional_id,bookings_count")
          .eq("shop_id", shop.id) as unknown as Promise<{
          data: { professional_id: string; bookings_count: number }[] | null;
        }>,
      ]);
      const svcCounts = new Map(
        (topSvcRes.data ?? []).map((r) => [r.service_id, r.bookings_count]),
      );
      const profCounts = new Map(
        (topProfRes.data ?? []).map((r) => [r.professional_id, r.bookings_count]),
      );
      const svcList = ((svcRes.data ?? []) as Service[])
        .map((s) => ({ ...s, bookings_count: svcCounts.get(s.id) ?? 0 }))
        .sort((a, b) => (b.bookings_count ?? 0) - (a.bookings_count ?? 0));
      const profList = ((profRes.data ?? []) as Professional[])
        .map((p) => ({ ...p, bookings_count: profCounts.get(p.id) ?? 0 }))
        .sort((a, b) => (b.bookings_count ?? 0) - (a.bookings_count ?? 0));
      setServices(svcList);
      setProfessionals(profList);
      setHours((hoursRes.data ?? []) as BusinessHour[]);
      if (statsRes.data) {
        setAggregate({
          average: Number(statsRes.data.avg_rating ?? 0),
          total: Number(statsRes.data.reviews_count ?? 0),
        });
      }
      setLoading(false);

      // Horários disponíveis hoje
      try {
        const { getPublicAvailability } = await import("@/lib/availability.functions");
        const av = await getPublicAvailability({ data: { shopId: shop.id, dateISO: todayISO } });
        const now = new Date();
        const seen = new Set<string>();
        const slots: string[] = [];
        for (const s of av?.slots ?? []) {
          if (seen.has(s.label)) continue;
          const [h, m] = s.label.split(":").map(Number);
          const d = new Date();
          d.setHours(h, m, 0, 0);
          if (d <= now) continue;
          seen.add(s.label);
          slots.push(s.label);
          if (slots.length >= 6) break;
        }
        setTodaySlots(slots);
      } catch {
        setTodaySlots([]);
      }
    })();
    // track view (once per mount)
    trackMarketplaceEvent({
      event: "shop_view",
      shopId: shop.id,
      city: shop.city,
      state: shop.state,
      source: "shop_page",
    });
  }, [shop.id, shop.city, shop.state]);

  const waNumber = shop.phone ? shop.phone.replace(/\D/g, "") : null;
  const waHref = waNumber
    ? `https://wa.me/${waNumber.length === 11 ? "55" + waNumber : waNumber}?text=${encodeURIComponent(`Olá, vim do marketplace e gostaria de agendar na ${shop.name}.`)}`
    : null;
  const trackBook = () =>
    trackMarketplaceEvent({ event: "book_click", shopId: shop.id, source: "shop_page" });
  const trackWa = () =>
    trackMarketplaceEvent({ event: "whatsapp_click", shopId: shop.id, source: "shop_page" });

  const todayWeekday = new Date().getDay();
  const fullAddress = [shop.address, shop.city, shop.state, shop.zip].filter(Boolean).join(" - ");

  function copy(value: string) {
    navigator.clipboard.writeText(value);
    toast.success("Copiado");
  }

  return (
    <div className="min-h-screen bg-background flex flex-col">
      <PublicHeader />

      <main className="max-w-6xl mx-auto px-4 py-6 space-y-6 flex-1 w-full">
        <nav aria-label="Breadcrumb" className="text-sm text-muted-foreground">
          <ol className="flex flex-wrap items-center gap-1.5">
            <li>
              <Link to="/sou-cliente" className="hover:text-foreground">
                Estabelecimentos
              </Link>
            </li>
            <li aria-hidden="true">›</li>
            <li className="text-foreground font-medium truncate max-w-[60vw]">{shop.name}</li>
          </ol>
        </nav>
        <div className="grid lg:grid-cols-[minmax(0,1fr)_360px] gap-6">
          {/* Main column */}
          <div className="space-y-6">
            {/* Header card */}
            <Card className="p-5">
              <div className="grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-4">
                <div className="h-16 w-16 shrink-0 rounded-full bg-muted overflow-hidden grid place-items-center">
                  <ResponsiveImage
                    src={getShopLogo(shop)}
                    alt={shop.name}
                    width={64}
                    height={64}
                    priority
                    onError={handleShopLogoError}
                    className="h-full w-full object-cover"
                  />
                </div>
                <div className="min-w-0">
                  <h1 className="text-xl md:text-2xl font-bold truncate">{shop.name}</h1>
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-muted-foreground mt-0.5">
                    <span className="inline-flex items-center gap-1">
                      <Star className="h-3.5 w-3.5 fill-yellow-500 text-yellow-500" />
                      {aggregate.total > 0 ? aggregate.average.toFixed(1) : "—"}
                      {aggregate.total > 0 && (
                        <span className="ml-1 text-xs">({aggregate.total})</span>
                      )}
                    </span>
                    {(shop.city || shop.state) && (
                      <span className="inline-flex items-center gap-1">
                        <MapPin className="h-3 w-3" />
                        {[shop.city, shop.state].filter(Boolean).join(" · ")}
                      </span>
                    )}
                    {ramosDaEmpresa(shop.ramos).map((ramo) => (
                      <Badge key={ramo.id} variant="secondary" className="h-5 text-[10px]">
                        {ramo.nome}
                      </Badge>
                    ))}
                  </div>
                  {(() => {
                    const kpi = (
                      shop as unknown as {
                        _kpi?: {
                          years_in_business: number;
                          appointments_completed: number;
                          active_professionals: number;
                        } | null;
                      }
                    )._kpi;
                    if (!kpi) return null;
                    const bits: string[] = [];
                    if (kpi.years_in_business > 0)
                      bits.push(
                        `${kpi.years_in_business} ${kpi.years_in_business === 1 ? "ano" : "anos"} no mercado`,
                      );
                    if (kpi.active_professionals > 0)
                      bits.push(
                        `${kpi.active_professionals} ${kpi.active_professionals === 1 ? "profissional" : "profissionais"}`,
                      );
                    if (kpi.appointments_completed > 0)
                      bits.push(
                        `+${kpi.appointments_completed.toLocaleString("pt-BR")} atendimentos`,
                      );
                    if (bits.length === 0) return null;
                    return <p className="text-xs text-muted-foreground mt-1">{bits.join(" · ")}</p>;
                  })()}
                </div>
                <div className="flex items-center gap-2">
                  <Button
                    size="icon"
                    variant="outline"
                    aria-label="Favoritar"
                    onClick={() => {
                      trackMarketplaceEvent({
                        event: "favorite_click",
                        shopId: shop.id,
                        source: "shop_page",
                      });
                      toast.success("Favoritado");
                    }}
                  >
                    <Heart className="h-4 w-4" />
                  </Button>
                  <Button
                    size="icon"
                    variant="outline"
                    aria-label="Compartilhar"
                    onClick={async () => {
                      const url = window.location.href;
                      trackMarketplaceEvent({
                        event: "share_click",
                        shopId: shop.id,
                        source: "shop_page",
                      });
                      try {
                        if (navigator.share) await navigator.share({ title: shop.name, url });
                        else {
                          await navigator.clipboard.writeText(url);
                          toast.success("Link copiado");
                        }
                      } catch {
                        /* ignore */
                      }
                    }}
                  >
                    <Share2 className="h-4 w-4" />
                  </Button>
                  {(shop.latitude && shop.longitude) || fullAddress ? (
                    <Button size="icon" variant="outline" aria-label="Como chegar" asChild>
                      <a
                        href={
                          shop.latitude && shop.longitude
                            ? `https://www.google.com/maps/dir/?api=1&destination=${shop.latitude},${shop.longitude}`
                            : `https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(fullAddress)}`
                        }
                        target="_blank"
                        rel="noopener"
                      >
                        <Navigation className="h-4 w-4" />
                      </a>
                    </Button>
                  ) : null}
                  <Button asChild className="bg-yellow-500 hover:bg-yellow-500/90 text-black">
                    <Link
                      to="/agendar/$shopSlug"
                      params={{ shopSlug: shop.slug }}
                      onClick={trackBook}
                    >
                      Agendar agora
                    </Link>
                  </Button>
                </div>
              </div>
            </Card>

            {/* Cover */}
            <Card className="overflow-hidden">
              <ResponsiveImage
                src={getShopBanner(shop)}
                alt={shop.name}
                width={1600}
                height={400}
                onError={handleShopBannerError}
                className="w-full h-64 object-cover"
              />
            </Card>

            {/* KPIs públicos */}
            <ShopKPIs shopId={shop.id} />

            {/* Tabs */}
            <Tabs defaultValue="servicos">
              <TabsList className="w-full justify-start overflow-x-auto">
                <TabsTrigger value="servicos">Serviços</TabsTrigger>
                <TabsTrigger value="profissionais">Profissionais</TabsTrigger>
                <TabsTrigger value="trabalhos">Trabalhos</TabsTrigger>
                <TabsTrigger value="galeria">Galeria</TabsTrigger>
                <TabsTrigger value="avaliacoes">
                  Avaliações
                  {aggregate.total > 0 && (
                    <span className="ml-1 text-xs opacity-70">({aggregate.total})</span>
                  )}
                </TabsTrigger>
                <TabsTrigger value="sobre">Sobre</TabsTrigger>
              </TabsList>

              <TabsContent value="servicos" className="space-y-2 mt-4">
                {loading ? (
                  <Loader2 className="h-5 w-5 animate-spin mx-auto my-8 text-muted-foreground" />
                ) : services.length === 0 ? (
                  <Card className="p-6 text-center text-sm text-muted-foreground">
                    Nenhum serviço cadastrado.
                  </Card>
                ) : (
                  services.map((s, idx) => (
                    <Card key={s.id} className="p-4 flex items-center justify-between gap-3">
                      <div className="min-w-0">
                        <div className="font-medium truncate flex items-center gap-2">
                          {s.name}
                          {idx < 3 && (s.bookings_count ?? 0) > 0 && (
                            <Badge variant="secondary" className="text-[10px] h-5">
                              {idx === 0 ? "Mais agendado" : "Top"}
                            </Badge>
                          )}
                        </div>
                        <div className="text-xs text-muted-foreground">
                          {s.duration_minutes} min
                          {s.category ? ` · ${s.category}` : ""}
                          {(s.bookings_count ?? 0) > 0 && ` · ${s.bookings_count} agendamentos`}
                        </div>
                      </div>
                      <div className="text-right shrink-0">
                        <div className="font-semibold">{formatMoney(s.price)}</div>
                      </div>
                    </Card>
                  ))
                )}
              </TabsContent>

              <TabsContent value="profissionais" className="mt-4">
                {loading ? (
                  <Loader2 className="h-5 w-5 animate-spin mx-auto my-8 text-muted-foreground" />
                ) : professionals.length === 0 ? (
                  <Card className="p-6 text-center text-sm text-muted-foreground">
                    Nenhum profissional cadastrado.
                  </Card>
                ) : (
                  <div className="grid sm:grid-cols-2 md:grid-cols-3 gap-3">
                    {professionals.map((p, idx) => (
                      <Card key={p.id} className="p-4 text-center relative">
                        {idx < 3 && (p.bookings_count ?? 0) > 0 && (
                          <Badge
                            variant="secondary"
                            className="absolute top-2 right-2 text-[10px] h-5"
                          >
                            {idx === 0 ? "Destaque" : "Top"}
                          </Badge>
                        )}
                        <div className="h-16 w-16 rounded-full bg-muted overflow-hidden mx-auto mb-2 grid place-items-center">
                          <ResponsiveImage
                            src={getBarberAvatar(p)}
                            alt={p.name}
                            width={64}
                            height={64}
                            onError={handleBarberAvatarError}
                            className="h-full w-full object-cover"
                          />
                        </div>
                        <div className="font-medium text-sm">{p.name}</div>
                        {p.specialty && (
                          <div className="text-xs text-muted-foreground truncate">
                            {p.specialty}
                          </div>
                        )}
                        {(p.bookings_count ?? 0) > 0 && (
                          <div className="text-[11px] text-muted-foreground mt-1">
                            {p.bookings_count} atendimentos
                          </div>
                        )}
                      </Card>
                    ))}
                  </div>
                )}
              </TabsContent>

              <TabsContent value="trabalhos" className="mt-4">
                <ShopPortfolio shopId={shop.id} />
              </TabsContent>

              <TabsContent value="galeria" className="mt-4">
                <ShopGallery shopId={shop.id} />
              </TabsContent>

              <TabsContent value="avaliacoes" className="mt-4 scroll-mt-24" id="avaliar">
                <ShopReviews shopId={shop.id} onAggregateChange={setAggregate} />
              </TabsContent>

              <TabsContent value="sobre" className="mt-4">
                <Card className="p-5 text-sm text-muted-foreground space-y-2">
                  {fullAddress && (
                    <p className="flex items-start gap-2">
                      <MapPin className="h-4 w-4 mt-0.5 shrink-0" />
                      {fullAddress}
                    </p>
                  )}
                  {/* email omitido do marketplace público por padrão de segurança */}
                  {shop.phone && <p>{formatPhone(shop.phone)}</p>}
                </Card>
              </TabsContent>
            </Tabs>
          </div>

          {/* Side panel */}
          <aside className="space-y-4">
            <ShopAmenities amenities={shop.amenities} />
            {/* Horários disponíveis hoje */}
            {todaySlots.length > 0 && (
              <Card className="p-5">
                <h3 className="font-semibold mb-1">Horários disponíveis hoje</h3>
                <p className="text-xs text-muted-foreground mb-3">Próximos horários livres</p>
                <div className="grid grid-cols-3 gap-2 mb-3">
                  {todaySlots.map((t) => (
                    <Button
                      key={t}
                      asChild
                      variant="outline"
                      size="sm"
                      className="font-mono"
                      onClick={trackBook}
                    >
                      <Link to="/agendar/$shopSlug" params={{ shopSlug: shop.slug }}>
                        {t}
                      </Link>
                    </Button>
                  ))}
                </div>
                <Button asChild className="w-full" size="sm">
                  <Link
                    to="/agendar/$shopSlug"
                    params={{ shopSlug: shop.slug }}
                    onClick={trackBook}
                  >
                    Ver Agenda Completa
                  </Link>
                </Button>
              </Card>
            )}

            {/* Location + OSM Map */}
            <Card className="p-5 space-y-3">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <h3 className="font-semibold mb-1">Localização</h3>
                  <p className="text-sm text-muted-foreground">
                    {fullAddress || "Endereço não informado"}
                  </p>
                </div>
              </div>
              <OsmMap latitude={shop.latitude} longitude={shop.longitude} address={fullAddress} />
            </Card>

            {/* Hours */}
            <Card className="p-5">
              <h3 className="font-semibold mb-3">Horário de atendimento</h3>
              {loading ? (
                <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" />
              ) : hours.length === 0 ? (
                <p className="text-sm text-muted-foreground">Não informado</p>
              ) : (
                <div className="space-y-1.5 text-sm">
                  {hours.map((h) => (
                    <div key={h.weekday} className="flex items-center justify-between">
                      <span className="flex items-center gap-2">
                        {WEEKDAYS[h.weekday]}
                        {h.weekday === todayWeekday && (
                          <Badge variant="secondary" className="h-5 text-[10px]">
                            Hoje
                          </Badge>
                        )}
                      </span>
                      <span className="text-muted-foreground">
                        {h.closed || !h.opens_at
                          ? "Fechado"
                          : `${h.opens_at.slice(0, 5)} - ${h.closes_at?.slice(0, 5) ?? ""}`}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </Card>

            {/* Formas de pagamento */}
            {shop.payment_methods && shop.payment_methods.length > 0 && (
              <Card className="p-5">
                <h3 className="font-semibold mb-3 flex items-center gap-2">
                  <CreditCard className="h-4 w-4 text-primary" aria-hidden />
                  Formas de pagamento
                </h3>
                <div className="flex flex-wrap gap-2">
                  {shop.payment_methods.map((m: string) => (
                    <Badge key={m} variant="secondary">
                      {PAYMENT_METHOD_LABELS[m] ?? m}
                    </Badge>
                  ))}
                </div>
              </Card>
            )}

            {/* Social */}
            {(shop.instagram_url ||
              shop.facebook_url ||
              shop.tiktok_url ||
              shop.website_url ||
              shop.phone) && (
              <Card className="p-5">
                <h3 className="font-semibold mb-3">Redes Sociais</h3>
                <div className="flex gap-2 flex-wrap">
                  {shop.phone && (
                    <a
                      href={`https://wa.me/${shop.phone.replace(/\D/g, "")}`}
                      target="_blank"
                      rel="noopener"
                      aria-label={`Abrir WhatsApp de ${shop.name}`}
                    >
                      <Button
                        size="icon"
                        variant="outline"
                        aria-label={`Abrir WhatsApp de ${shop.name}`}
                      >
                        <LogoMarca marca="whatsapp" />
                      </Button>
                    </a>
                  )}
                  {shop.instagram_url && (
                    <a
                      href={shop.instagram_url}
                      target="_blank"
                      rel="noopener"
                      aria-label={`Instagram de ${shop.name}`}
                    >
                      <Button
                        size="icon"
                        variant="outline"
                        aria-label={`Instagram de ${shop.name}`}
                      >
                        <LogoMarca marca="instagram" />
                      </Button>
                    </a>
                  )}
                  {shop.facebook_url && (
                    <a
                      href={shop.facebook_url}
                      target="_blank"
                      rel="noopener"
                      aria-label={`Facebook de ${shop.name}`}
                    >
                      <Button size="icon" variant="outline" aria-label={`Facebook de ${shop.name}`}>
                        <LogoMarca marca="facebook" />
                      </Button>
                    </a>
                  )}
                  {shop.tiktok_url && (
                    <a
                      href={shop.tiktok_url}
                      target="_blank"
                      rel="noopener"
                      aria-label={`TikTok de ${shop.name}`}
                    >
                      <Button size="icon" variant="outline" aria-label={`TikTok de ${shop.name}`}>
                        <LogoMarca marca="tiktok" />
                      </Button>
                    </a>
                  )}
                  {shop.website_url && (
                    <a
                      href={shop.website_url}
                      target="_blank"
                      rel="noopener"
                      aria-label={`Site de ${shop.name}`}
                    >
                      <Button size="icon" variant="outline" aria-label={`Site de ${shop.name}`}>
                        <Globe className="h-4 w-4" />
                      </Button>
                    </a>
                  )}
                </div>
              </Card>
            )}

            {/* Contact */}
            {shop.phone && (
              <Card className="p-5">
                <h3 className="font-semibold mb-3">Contato</h3>
                <div className="space-y-2">
                  <div className="flex items-center justify-between text-sm">
                    <span className="flex items-center gap-2">
                      <Phone className="h-4 w-4 text-muted-foreground" aria-hidden="true" />
                      {formatPhone(shop.phone)}
                    </span>
                    <Button
                      size="icon"
                      variant="ghost"
                      onClick={() => copy(shop.phone!)}
                      aria-label="Copiar telefone"
                    >
                      <Copy className="h-3.5 w-3.5" />
                    </Button>
                  </div>
                </div>
              </Card>
            )}
          </aside>
        </div>
      </main>

      {/* CTA fixo — mobile e desktop */}
      <div className="sticky bottom-0 z-40 border-t bg-background/95 backdrop-blur supports-[backdrop-filter]:bg-background/80">
        <div className="max-w-6xl mx-auto px-4 py-3 flex items-center gap-2">
          <div className="hidden sm:flex flex-1 min-w-0 items-center gap-2">
            <div className="h-9 w-9 rounded-full bg-muted overflow-hidden shrink-0 grid place-items-center">
              <ResponsiveImage
                src={getShopLogo(shop)}
                alt=""
                aria-hidden="true"
                width={36}
                height={36}
                onError={handleShopLogoError}
                className="h-full w-full object-cover"
              />
            </div>
            <div className="min-w-0">
              <div className="text-sm font-medium truncate">{shop.name}</div>
              <div className="text-xs text-muted-foreground inline-flex items-center gap-1">
                <Star className="h-3 w-3 fill-yellow-500 text-yellow-500" />
                {aggregate.total > 0
                  ? `${aggregate.average.toFixed(1)} (${aggregate.total})`
                  : "Novo"}
              </div>
            </div>
          </div>
          {waHref && (
            <Button
              asChild
              variant="outline"
              className="flex-1 sm:flex-none border-green-600 text-green-700 hover:bg-green-50 dark:hover:bg-green-950"
            >
              <a href={waHref} target="_blank" rel="noopener" onClick={trackWa}>
                <LogoMarca marca="whatsapp" className="mr-2" />
                <span className="sm:inline">WhatsApp</span>
              </a>
            </Button>
          )}
          <Button
            asChild
            className="flex-1 sm:flex-none bg-yellow-500 hover:bg-yellow-500/90 text-black"
          >
            <Link to="/agendar/$shopSlug" params={{ shopSlug: shop.slug }} onClick={trackBook}>
              Agendar agora
            </Link>
          </Button>
        </div>
      </div>

      {/* WhatsApp flutuante */}
      {waHref && (
        <a
          href={waHref}
          target="_blank"
          rel="noopener"
          onClick={trackWa}
          aria-label="Falar no WhatsApp"
          className="fixed bottom-24 right-4 z-50 grid h-14 w-14 place-items-center rounded-full border border-black/5 bg-white shadow-lg transition-transform hover:scale-105"
        >
          <LogoMarca marca="whatsapp" className="h-8 w-8" />
        </a>
      )}

      <PublicFooter />
    </div>
  );
}
