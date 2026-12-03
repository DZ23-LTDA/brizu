import { logger } from "@/lib/logger";
import { createOptimizedSignedImageUrlMap } from "@/lib/media/storage-image-delivery";
/**
 * Server-only helpers for resolving shop logo/cover URLs.
 *
 * SEGURANÇA: o bucket `shop-assets` é privado. Os signed URLs gerados aqui
 * só são liberados quando o path solicitado é EXATAMENTE igual ao
 * `logo_url`/`cover_url` registrado em `public.shops` para uma loja que está
 * publicamente visível no marketplace (`marketplace_visible = true` e
 * `plan_status = 'active'`). Conhecer um path válido não é suficiente para
 * obter um signed URL — o relacionamento precisa existir no banco.
 */

const SIGNED_TTL_SECONDS = 60 * 60 * 24 * 7;
const BUCKET = "shop-assets";
const MAX_PATHS_PER_REQUEST = 100;
const MAX_PATH_LENGTH = 512;
// Mesma regra defensiva do wrapper client-safe (sem ".." / barra inicial / etc.).
const SAFE_PATH = /^[A-Za-z0-9_-]+(?:\/[A-Za-z0-9._-]+)+$/;

function isFullUrl(value: string | null | undefined): value is string {
  return !!value && /^https?:\/\//i.test(value);
}

function isSafeRelativePath(path: string): boolean {
  if (typeof path !== "string") return false;
  if (path.length === 0 || path.length > MAX_PATH_LENGTH) return false;
  if (path.includes("..") || path.includes("\\") || path.includes("\0")) return false;
  if (path.startsWith("/") || path.startsWith(".")) return false;
  return SAFE_PATH.test(path);
}

function collectPaths(inputs: Array<string | null | undefined>): string[] {
  const paths = new Set<string>();
  for (const value of inputs) {
    if (!value || isFullUrl(value)) continue;
    if (!isSafeRelativePath(value)) continue;
    paths.add(value);
    if (paths.size >= MAX_PATHS_PER_REQUEST) break;
  }
  return Array.from(paths);
}

/**
 * Filtra a lista de paths, mantendo apenas os que estão referenciados como
 * logo/cover de uma loja publicamente visível no marketplace.
 */
async function filterPubliclyAuthorizedPaths(paths: string[]): Promise<string[]> {
  if (paths.length === 0) return [];
  try {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data, error } = await supabaseAdmin
      .from("shops")
      .select("logo_url, cover_url")
      .eq("marketplace_visible", true)
      .eq("plan_status", "active")
      .or(
        // Match exato em logo_url OU cover_url
        [
          `logo_url.in.(${paths.map((p) => `"${p.replace(/"/g, '""')}"`).join(",")})`,
          `cover_url.in.(${paths.map((p) => `"${p.replace(/"/g, '""')}"`).join(",")})`,
        ].join(","),
      );
    if (error) {
      logger.error("[shop-asset-url] auth lookup error", error);
      return [];
    }
    const allowed = new Set<string>();
    for (const row of data ?? []) {
      const logo = (row as { logo_url?: string | null }).logo_url;
      const cover = (row as { cover_url?: string | null }).cover_url;
      if (logo && paths.includes(logo)) allowed.add(logo);
      if (cover && paths.includes(cover)) allowed.add(cover);
    }
    return Array.from(allowed);
  } catch (err) {
    logger.error("[shop-asset-url] auth lookup exception", err);
    return [];
  }
}

export async function signShopAssetPaths(paths: string[]): Promise<Record<string, string>> {
  const cleanPaths = (Array.isArray(paths) ? paths : [])
    .filter((p): p is string => typeof p === "string" && isSafeRelativePath(p))
    .slice(0, MAX_PATHS_PER_REQUEST);
  if (cleanPaths.length === 0) return {};

  const authorized = await filterPubliclyAuthorizedPaths(cleanPaths);
  if (authorized.length === 0) return {};

  try {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    return await createOptimizedSignedImageUrlMap({
      storage: supabaseAdmin.storage,
      bucket: BUCKET,
      paths: authorized,
      expiresIn: SIGNED_TTL_SECONDS,
    });
  } catch (error) {
    logger.error("[shop-asset-url] handler exception", error);
    return {};
  }
}

export function applyShopAssetUrl(
  value: string | null | undefined,
  map: Record<string, string>,
): string | null {
  if (!value) return null;
  if (isFullUrl(value)) return value;
  return map[value] ?? null;
}

export async function resolveShopAssetsForRows<
  T extends { logo_url?: string | null; cover_url?: string | null },
>(rows: T[]): Promise<T[]> {
  const paths = collectPaths(rows.flatMap((row) => [row.logo_url, row.cover_url]));
  if (paths.length === 0) return rows;

  const map = await signShopAssetPaths(paths);
  return rows.map((row) => ({
    ...row,
    logo_url: applyShopAssetUrl(row.logo_url, map),
    cover_url: applyShopAssetUrl(row.cover_url, map),
  }));
}
