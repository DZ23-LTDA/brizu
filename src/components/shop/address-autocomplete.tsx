import { useEffect, useRef, useState } from "react";
import { Loader2, MapPin, Search } from "lucide-react";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

export type GeoPick = {
  display_name: string;
  lat: number;
  lng: number;
};

type NominatimResult = {
  display_name: string;
  lat: string;
  lon: string;
  place_id: number;
};

/**
 * Address autocomplete using OpenStreetMap Nominatim (free, no API key).
 * Debounced 400ms. Brazil-biased by default.
 */
export function AddressAutocomplete({
  onPick,
  countryCodes = "br",
  label = "Buscar endereço",
}: {
  onPick: (g: GeoPick) => void;
  countryCodes?: string;
  label?: string;
}) {
  const [q, setQ] = useState("");
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [results, setResults] = useState<NominatimResult[]>([]);
  const tRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    if (tRef.current) clearTimeout(tRef.current);
    if (q.trim().length < 3) {
      setResults([]);
      return;
    }
    tRef.current = setTimeout(async () => {
      setLoading(true);
      try {
        const url = new URL("https://nominatim.openstreetmap.org/search");
        url.searchParams.set("format", "json");
        url.searchParams.set("addressdetails", "0");
        url.searchParams.set("limit", "6");
        url.searchParams.set("countrycodes", countryCodes);
        url.searchParams.set("q", q.trim());
        const res = await fetch(url.toString(), {
          headers: { Accept: "application/json" },
        });
        const data: NominatimResult[] = await res.json();
        setResults(data);
        setOpen(true);
      } catch {
        setResults([]);
      } finally {
        setLoading(false);
      }
    }, 400);
    return () => {
      if (tRef.current) clearTimeout(tRef.current);
    };
  }, [q, countryCodes]);

  return (
    <div className="relative">
      <Label className="text-xs">{label}</Label>
      <div className="relative">
        <Search className="h-4 w-4 absolute left-2 top-1/2 -translate-y-1/2 text-muted-foreground" />
        <Input
          value={q}
          onChange={(e) => setQ(e.target.value)}
          onFocus={() => results.length > 0 && setOpen(true)}
          onBlur={() => setTimeout(() => setOpen(false), 150)}
          placeholder="Ex: Av. Paulista, 1000, São Paulo"
          className="pl-8"
        />
        {loading && (
          <Loader2 className="h-4 w-4 absolute right-2 top-1/2 -translate-y-1/2 animate-spin text-muted-foreground" />
        )}
      </div>
      {open && results.length > 0 && (
        <div className="absolute z-50 left-0 right-0 mt-1 bg-popover border border-border rounded-md shadow-lg max-h-72 overflow-auto">
          {results.map((r) => (
            <button
              key={r.place_id}
              type="button"
              onMouseDown={(e) => {
                e.preventDefault();
                onPick({
                  display_name: r.display_name,
                  lat: parseFloat(r.lat),
                  lng: parseFloat(r.lon),
                });
                setQ(r.display_name);
                setOpen(false);
              }}
              className="w-full text-left px-3 py-2 text-sm hover:bg-accent flex items-start gap-2 border-b border-border last:border-0"
            >
              <MapPin className="h-3.5 w-3.5 mt-0.5 text-primary shrink-0" />
              <span className="text-foreground">{r.display_name}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
