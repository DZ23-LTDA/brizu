import { useEffect, useMemo, useState } from "react";
import { Search, X, MapPin, Navigation } from "lucide-react";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { ShopCard } from "./shop-card";
import { MarketplaceEmpty, MarketplaceError, MarketplaceLoading } from "./marketplace-states";
import { distanceKm, useGeolocation } from "@/lib/comum/geo";
import { normalizeTerm, segmentosNaVitrine, type VerticalDef } from "@/lib/marketplace/verticals";

/** Raios (km) da busca progressiva por proximidade. */
const RADIUS_STEPS = [25, 50, 100] as const;
import type { MarketplaceShop } from "@/lib/marketplace/marketplace.functions";

/**
 * Explorador de estabelecimentos: busca, segmento, UF, cidade e proximidade.
 *
 * ORIGEM COMPARTILHADA com `dz23barber` e `dz23-beleza`. Nada confere que os
 * repositórios sigam iguais. Este arquivo mudou aqui depois da origem (último
 * ajuste, pelo histórico do git: 2026-12-16): não presuma igualdade; ao copiar
 * para lá, compare antes.
 *
 * Recebe a lista JÁ filtrada por vertical pelo servidor. O filtro fino
 * (texto, segmento, UF, cidade, distância) roda no cliente sobre esse conjunto,
 * porque é interação de digitar e clicar — ida ao servidor a cada tecla seria
 * pior para o usuário e para o banco.
 */
export function MarketplaceExplorer({
  shops,
  vertical,
  status,
  onRetry,
  lockedCity,
  lockedUf,
}: {
  shops: MarketplaceShop[];
  vertical: VerticalDef;
  status: "loading" | "error" | "ready";
  onRetry?: (() => void) | undefined;
  lockedCity?: string | undefined;
  lockedUf?: string | undefined;
}) {
  const [q, setQ] = useState("");
  const [segment, setSegment] = useState<string | null>(null);
  const [uf, setUf] = useState<string>(lockedUf ?? "");
  const [city, setCity] = useState<string>(lockedCity ?? "");
  const [nearMe, setNearMe] = useState(false);
  const [showFarAway, setShowFarAway] = useState(false);
  const geo = useGeolocation();

  useEffect(() => {
    if (lockedUf !== undefined) setUf(lockedUf);
  }, [lockedUf]);
  useEffect(() => {
    if (lockedCity !== undefined) setCity(lockedCity);
  }, [lockedCity]);

  /** Só oferecemos um segmento como filtro se alguma loja realmente o tem. */
  const availableSegments = useMemo(() => {
    const present = new Set<string>();
    for (const s of shops) for (const id of s.segments) present.add(id);
    return segmentosNaVitrine(vertical).filter((s) => present.has(s.id));
  }, [shops, vertical]);

  const ufOptions = useMemo(() => {
    const set = new Set<string>();
    for (const s of shops) if (s.state) set.add(s.state.toUpperCase());
    return Array.from(set).sort();
  }, [shops]);

  const cityOptions = useMemo(() => {
    const set = new Set<string>();
    for (const s of shops) {
      if (!s.city) continue;
      if (uf && s.state?.toUpperCase() !== uf.toUpperCase()) continue;
      set.add(s.city);
    }
    return Array.from(set).sort((a, b) => a.localeCompare(b, "pt-BR"));
  }, [shops, uf]);

  /*
   * Raios progressivos, comportamento trazido de `/buscar` do DZ23 Barber, que
   * era o melhor dos dois: em vez de listar o país inteiro ordenado por
   * distância, mostra o primeiro raio que tem resultado. Quem procura "perto de
   * mim" quer o que dá para ir hoje, não a loja mais próxima a 600 km.
   */
  const filtered = useMemo(() => {
    const needle = normalizeTerm(q);
    let list = shops.map((s) => ({
      shop: s,
      distance:
        geo.coords && s.latitude != null && s.longitude != null
          ? distanceKm(geo.coords, { lat: s.latitude, lng: s.longitude })
          : null,
    }));

    if (segment) list = list.filter((x) => x.shop.segments.includes(segment));
    if (uf) list = list.filter((x) => (x.shop.state ?? "").toUpperCase() === uf.toUpperCase());
    if (city) list = list.filter((x) => normalizeTerm(x.shop.city) === normalizeTerm(city));
    if (needle) {
      list = list.filter((x) =>
        [x.shop.name, x.shop.city, x.shop.state, x.shop.address].some((v) =>
          normalizeTerm(v).includes(needle),
        ),
      );
    }

    if (nearMe && geo.coords) {
      const withCoords = list
        .filter((x) => x.distance != null)
        .sort((a, b) => (a.distance ?? Infinity) - (b.distance ?? Infinity));

      const radius = RADIUS_STEPS.find((r) =>
        withCoords.some((x) => (x.distance ?? Infinity) <= r),
      );

      if (radius != null) {
        return withCoords.filter((x) => (x.distance ?? Infinity) <= radius);
      }
      // Nada dentro de 100 km: só mostramos o resto se a pessoa pedir.
      return showFarAway ? withCoords : [];
    }

    return list;
  }, [shops, q, segment, uf, city, nearMe, showFarAway, geo.coords]);

  const hasFarAwayOnly =
    nearMe && !!geo.coords && filtered.length === 0 && !showFarAway && shops.length > 0;

  const hasActiveFilter = !!(q || segment || (uf && !lockedUf) || (city && !lockedCity) || nearMe);

  function clearFilters() {
    setQ("");
    setSegment(null);
    setNearMe(false);
    setShowFarAway(false);
    if (!lockedUf) setUf("");
    if (!lockedCity) setCity("");
  }

  return (
    <div className="space-y-8">
      <div className="space-y-4">
        <div className="flex flex-col gap-3 sm:flex-row">
          <div className="relative flex-1">
            <Search
              className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground"
              aria-hidden="true"
            />
            <Input
              value={q}
              onChange={(e) => setQ(e.target.value)}
              placeholder={`Buscar por nome, bairro ou cidade`}
              aria-label={`Buscar ${vertical.placePlural}`}
              className="pl-9"
            />
            {q ? (
              <button
                type="button"
                onClick={() => setQ("")}
                aria-label="Limpar busca"
                className="absolute right-2 top-1/2 -translate-y-1/2 rounded-full p-1 text-muted-foreground hover:bg-muted"
              >
                <X className="h-4 w-4" />
              </button>
            ) : null}
          </div>

          <Button
            type="button"
            variant={nearMe ? "default" : "outline"}
            onClick={() => {
              if (!nearMe) geo.request();
              setNearMe((v) => !v);
            }}
            aria-pressed={nearMe}
            className="gap-2 sm:w-auto"
          >
            <Navigation className="h-4 w-4" aria-hidden="true" />
            Perto de mim
          </Button>
        </div>

        {geo.error && nearMe ? (
          <p role="status" className="text-sm text-muted-foreground">
            Não conseguimos usar sua localização. Você pode filtrar por cidade abaixo.
          </p>
        ) : null}

        {!lockedUf && ufOptions.length > 1 ? (
          <FilterRow label="Estado">
            <FilterChip active={!uf} onClick={() => setUf("")}>
              Todos
            </FilterChip>
            {ufOptions.map((option) => (
              <FilterChip
                key={option}
                active={uf === option}
                onClick={() => {
                  setUf(option);
                  setCity("");
                }}
              >
                {option}
              </FilterChip>
            ))}
          </FilterRow>
        ) : null}

        {!lockedCity && cityOptions.length > 1 ? (
          <FilterRow label="Cidade">
            <FilterChip active={!city} onClick={() => setCity("")}>
              Todas
            </FilterChip>
            {cityOptions.map((option) => (
              <FilterChip key={option} active={city === option} onClick={() => setCity(option)}>
                {option}
              </FilterChip>
            ))}
          </FilterRow>
        ) : null}

        {availableSegments.length > 1 ? (
          <FilterRow label="Serviço">
            <FilterChip active={!segment} onClick={() => setSegment(null)}>
              Todos
            </FilterChip>
            {availableSegments.map((s) => (
              <FilterChip
                key={s.id}
                active={segment === s.id}
                onClick={() => setSegment(segment === s.id ? null : s.id)}
              >
                {s.label}
              </FilterChip>
            ))}
          </FilterRow>
        ) : null}
      </div>

      {status === "loading" ? (
        <MarketplaceLoading />
      ) : status === "error" ? (
        <MarketplaceError onRetry={onRetry} />
      ) : filtered.length === 0 ? (
        <MarketplaceEmpty
          title={
            hasFarAwayOnly
              ? "Nada num raio de 100 km"
              : hasActiveFilter
                ? "Nenhum resultado para esses filtros"
                : `Ainda não há ${vertical.placePlural} por aqui`
          }
          description={
            hasFarAwayOnly
              ? "Não encontramos nada perto o suficiente para ir hoje. Você pode ver os mais distantes mesmo assim."
              : hasActiveFilter
                ? "Tente ampliar a busca — remover o filtro de serviço ou de cidade costuma resolver."
                : `Assim que o primeiro estabelecimento da região publicar o perfil, ele aparece aqui.`
          }
          action={
            hasFarAwayOnly ? (
              <Button variant="outline" onClick={() => setShowFarAway(true)}>
                Ver estabelecimentos mais distantes
              </Button>
            ) : hasActiveFilter ? (
              <Button variant="outline" onClick={clearFilters}>
                Limpar filtros
              </Button>
            ) : null
          }
        />
      ) : (
        <>
          <p className="text-sm text-muted-foreground" role="status">
            {filtered.length}{" "}
            {filtered.length === 1 ? vertical.placeSingular : vertical.placePlural}
            {city ? ` em ${city}` : uf ? ` em ${uf}` : ""}
          </p>
          {filtered.some((x) => x.shop.premium) ? (
            <p className="text-xs text-muted-foreground">
              Patrocinado é uma posição paga no topo. Não muda as avaliações nem a ordem por
              distância.
            </p>
          ) : null}
          <ul className="grid grid-cols-1 gap-6 sm:grid-cols-2 lg:grid-cols-3">
            {filtered.map(({ shop, distance }, i) => (
              <li key={shop.id} className="relative">
                <ShopCard shop={shop} vertical={vertical} priority={i < 3} />
                {nearMe && distance != null ? (
                  <span className="pointer-events-none absolute right-3 top-3 rounded-full bg-background/90 px-2 py-0.5 text-xs font-bold">
                    <MapPin className="mr-1 inline h-3 w-3" aria-hidden="true" />
                    {distance < 1 ? "menos de 1 km" : `${Math.round(distance)} km`}
                  </span>
                ) : null}
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}

function FilterRow({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex flex-wrap items-center gap-2">
      <span className="text-xs font-bold text-muted-foreground">{label}</span>
      {children}
    </div>
  );
}

function FilterChip({
  active,
  onClick,
  children,
}: {
  active: boolean;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={active}
      className={cn(
        "rounded-full border px-3 py-1.5 text-xs font-bold transition-colors",
        "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2",
        active
          ? "border-primary bg-primary text-primary-foreground"
          : "border-border text-muted-foreground hover:border-primary/40 hover:text-foreground",
      )}
    >
      {children}
    </button>
  );
}
