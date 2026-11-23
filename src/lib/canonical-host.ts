/**
 * Canonical host guard.
 * Apenas www.dz23barber.com.br é canônico. O ápice é redirecionado no servidor;
 * se algum proxy contornar esse redirect, o guard do cliente ainda aplica
 * noindex/nofollow, assim como em previews e localhost.
 */
export const CANONICAL_HOSTS = ["www.dz23barber.com.br"] as const;

export function isCanonicalHost(host?: string | null): boolean {
  if (!host) return false;
  const clean = host.toLowerCase().split(":")[0].trim();
  return (CANONICAL_HOSTS as readonly string[]).includes(clean);
}

export function getCurrentHost(): string | null {
  if (typeof window === "undefined") return null;
  return window.location.hostname;
}

export function isCurrentHostCanonical(): boolean {
  return isCanonicalHost(getCurrentHost());
}
