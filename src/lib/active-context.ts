// Active Context store — Multi Context Identity Engine
// Persists which "hat" the user is wearing (owner of shop X, professional of shop Y,
// customer of shop Z, super_admin, etc.). One login, multiple contexts.

export type ContextKind =
  | "platform" // super_admin
  | "admin" // owner | admin | manager | reception of a shop
  | "professional" // professional row in a shop
  | "customer"; // client row in a shop

export type AdminRole = "owner" | "admin" | "manager" | "reception";

export type UserContext = {
  /** Stable key for storage. */
  key: string;
  kind: ContextKind;
  /** Specific role for admin kind. */
  role?: AdminRole | "super_admin" | "professional" | "customer";
  shopId?: string;
  shopName?: string;
  /** Pretty label for UI. */
  label: string;
  /** Route to navigate when this context becomes active. */
  path: string;
};

const STORAGE_KEY = "dz23.active_context_key";

export function getActiveContextKey(): string | null {
  if (typeof window === "undefined") return null;
  try {
    return window.localStorage.getItem(STORAGE_KEY);
  } catch {
    return null;
  }
}

export function setActiveContextKey(key: string | null) {
  if (typeof window === "undefined") return;
  try {
    if (key) window.localStorage.setItem(STORAGE_KEY, key);
    else window.localStorage.removeItem(STORAGE_KEY);
    window.dispatchEvent(new CustomEvent("dz23:context-changed", { detail: key }));
  } catch {
    /* ignore */
  }
}

export function buildContextKey(c: Omit<UserContext, "key" | "label" | "path">): string {
  return [c.kind, c.role ?? "-", c.shopId ?? "-"].join(":");
}
