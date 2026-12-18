import { useEffect, useState } from "react";

export type Coords = { lat: number; lng: number };

/** Haversine distance in km between two coordinates. */
export function distanceKm(a: Coords, b: Coords): number {
  const R = 6371;
  const toRad = (n: number) => (n * Math.PI) / 180;
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

export function formatDistance(km: number | null | undefined): string {
  if (km == null || !isFinite(km)) return "";
  if (km < 1) return `${Math.round(km * 1000)}m`;
  if (km < 10) return `${km.toFixed(2)}km`;
  return `${km.toFixed(1)}km`;
}

type GeoState =
  | { status: "idle" | "loading" | "denied" | "unsupported"; coords: null; error: string | null }
  | { status: "ready"; coords: Coords; error: null };

export function useGeolocation(): GeoState & { request: () => void; clear: () => void } {
  const [state, setState] = useState<GeoState>({
    status: "idle",
    coords: null,
    error: null,
  });

  function request() {
    if (typeof navigator === "undefined" || !navigator.geolocation) {
      setState({ status: "unsupported", coords: null, error: "Geolocalização indisponível" });
      return;
    }
    setState({ status: "loading", coords: null, error: null });
    navigator.geolocation.getCurrentPosition(
      (pos) =>
        setState({
          status: "ready",
          coords: { lat: pos.coords.latitude, lng: pos.coords.longitude },
          error: null,
        }),
      (err) =>
        setState({
          status: "denied",
          coords: null,
          error: err.message || "Permissão negada",
        }),
      { enableHighAccuracy: false, timeout: 10_000, maximumAge: 5 * 60_000 },
    );
  }

  function clear() {
    setState({ status: "idle", coords: null, error: null });
  }

  useEffect(() => {
    request();
  }, []);

  return { ...state, request, clear };
}
