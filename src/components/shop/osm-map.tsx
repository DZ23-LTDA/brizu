import { Navigation, MapPin } from "lucide-react";
import { Button } from "@/components/ui/button";
import { distanceKm, formatDistance, useGeolocation } from "@/lib/geo";

type Props = {
  latitude: number | null | undefined;
  longitude: number | null | undefined;
  address?: string | null;
  height?: number;
};

/**
 * OpenStreetMap embed (sem chave, sem custo) + botão GPS "Abrir rota"
 * + distância em km a partir da localização do usuário.
 *
 * Usa o iframe oficial do openstreetmap.org/export/embed.html — não requer
 * licença, sem token. O botão "Abrir rota" abre o OSM Routing direto no
 * dispositivo do usuário, que usa o GPS nativo do app de mapas.
 */
export function OsmMap({ latitude, longitude, address, height = 220 }: Props) {
  const { coords } = useGeolocation();

  if (latitude == null || longitude == null) {
    return (
      <div className="rounded-md border border-dashed border-border p-4 text-center text-xs text-muted-foreground">
        <MapPin className="h-4 w-4 mx-auto mb-1 opacity-50" />
        Localização não informada
      </div>
    );
  }

  const delta = 0.005;
  const bbox = [longitude - delta, latitude - delta, longitude + delta, latitude + delta].join(",");
  const embedUrl = `https://www.openstreetmap.org/export/embed.html?bbox=${bbox}&layer=mapnik&marker=${latitude},${longitude}`;

  const routeUrl = coords
    ? `https://www.openstreetmap.org/directions?from=${coords.lat},${coords.lng}&to=${latitude},${longitude}`
    : `https://www.openstreetmap.org/?mlat=${latitude}&mlon=${longitude}#map=17/${latitude}/${longitude}`;

  const distance = coords ? distanceKm(coords, { lat: latitude, lng: longitude }) : null;

  return (
    <div className="space-y-2">
      <div className="rounded-md overflow-hidden border border-border">
        <iframe
          title={address ?? "Mapa"}
          src={embedUrl}
          style={{ height, width: "100%", border: 0 }}
          loading="lazy"
        />
      </div>
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs text-muted-foreground">
          {distance != null
            ? `${formatDistance(distance)} de você`
            : "Ative GPS para ver distância"}
        </span>
        <Button asChild size="sm" variant="outline">
          <a href={routeUrl} target="_blank" rel="noopener">
            <Navigation className="h-3.5 w-3.5 mr-1.5" />
            Abrir rota
          </a>
        </Button>
      </div>
    </div>
  );
}
