import { AMENITY_DEFS, type AmenitiesMap } from "@/components/shop/amenity-defs";

import { Card } from "@/components/ui/card";

export function ShopAmenities({ amenities }: { amenities: AmenitiesMap | null | undefined }) {
  const active = AMENITY_DEFS.filter((a) => amenities?.[a.key]);
  if (active.length === 0) return null;
  return (
    <Card className="p-5">
      <h3 className="font-semibold mb-3">Comodidades</h3>
      <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
        {active.map((a) => {
          const Icon = a.icon;
          return (
            <div key={a.key} className="flex items-center gap-2 text-sm text-muted-foreground">
              <Icon className="h-4 w-4 text-primary shrink-0" aria-hidden />
              <span className="truncate">{a.label}</span>
            </div>
          );
        })}
      </div>
    </Card>
  );
}
