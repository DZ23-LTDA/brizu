import { Link } from "@tanstack/react-router";
import { MapPin, Star, Megaphone } from "lucide-react";
import { cn } from "@/lib/utils";
import { Badge } from "@/components/ui/badge";
import { ShopVisual } from "./shop-visual";
import type { MarketplaceShop } from "@/lib/marketplace/marketplace.functions";
import type { VerticalDef } from "@/lib/marketplace/verticals";

/**
 * Card de estabelecimento no marketplace.
 *
 * ORIGEM COMPARTILHADA com `dz23barber` e `dz23-beleza`. Nada confere que os
 * repositórios sigam iguais. Este arquivo mudou aqui depois da origem (último
 * ajuste, pelo histórico do git: 2026-11-27): não presuma igualdade; ao copiar
 * para lá, compare antes.
 *
 * Usa apenas tokens semânticos que existem nos DOIS temas (`primary`,
 * `muted-foreground`, `border`, `card`). Nada de `gold-ink` aqui: a identidade
 * — marinho/ouro no Barber, vinho/marfim no Beleza — vem do tema de cada
 * repositório, e é isso que permite o mesmo componente parecer de casa nos dois
 * sem virar cópia visual literal.
 */
export function ShopCard({
  shop,
  vertical,
  priority = false,
}: {
  shop: MarketplaceShop;
  vertical: VerticalDef;
  priority?: boolean;
}) {
  const rating = shop.avg_rating > 0 ? shop.avg_rating.toFixed(1) : null;
  const segmentLabels = vertical.segments
    .filter((s) => shop.segments.includes(s.id))
    .slice(0, 3)
    .map((s) => s.label);

  return (
    <Link
      to="/$slug"
      params={{ slug: shop.slug }}
      preload="intent"
      className={cn(
        "group flex flex-col overflow-hidden rounded-2xl border border-border bg-card transition-[color,background-color,border-color,box-shadow,opacity,transform]",
        "hover:-translate-y-0.5 hover:border-primary/40 hover:shadow-lg",
        "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2",
      )}
    >
      <div className="relative aspect-[16/9] w-full overflow-hidden bg-muted">
        <ShopVisual
          name={shop.name}
          src={shop.cover_url ?? shop.logo_url}
          primaryColor={shop.primary_color}
          rounded="rounded-none"
          priority={priority}
          className="transition-transform duration-500 group-hover:scale-[1.03]"
        />
        {shop.premium ? (
          <Badge className="absolute left-3 top-3 gap-1 border-none bg-primary text-primary-foreground">
            <Megaphone className="h-3 w-3" aria-hidden="true" /> Patrocinado
          </Badge>
        ) : null}
      </div>

      <div className="flex flex-1 flex-col gap-2 p-4">
        <div className="flex items-start justify-between gap-3">
          <h3 className="truncate font-display text-lg font-bold leading-tight">{shop.name}</h3>
          {rating ? (
            <span className="flex shrink-0 items-center gap-1 text-sm font-bold">
              <Star className="h-3.5 w-3.5 fill-current text-primary" aria-hidden="true" />
              {rating}
              <span className="sr-only">de 5, com {shop.reviews_count} avaliações</span>
              <span aria-hidden="true" className="font-normal text-muted-foreground">
                ({shop.reviews_count})
              </span>
            </span>
          ) : (
            <span className="shrink-0 text-xs text-muted-foreground">Sem avaliações</span>
          )}
        </div>

        {shop.city ? (
          <p className="flex items-center gap-1.5 text-sm text-muted-foreground">
            <MapPin className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            <span className="truncate">
              {shop.city}
              {shop.state ? `, ${shop.state.toUpperCase()}` : ""}
            </span>
          </p>
        ) : null}

        {segmentLabels.length > 0 ? (
          <ul className="mt-auto flex flex-wrap gap-1.5 pt-2">
            {segmentLabels.map((label) => (
              <li
                key={label}
                className="rounded-full border border-border px-2 py-0.5 text-xs font-bold text-muted-foreground"
              >
                {label}
              </li>
            ))}
          </ul>
        ) : null}
      </div>
    </Link>
  );
}
