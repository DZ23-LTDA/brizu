/** Client-safe server function wrapper for public shop logo/cover URLs. */
import { createServerFn } from "@tanstack/react-start";

const MAX_PATHS_PER_REQUEST = 100;
const MAX_PATH_LENGTH = 512;
// Caminhos válidos dentro do bucket "shop-assets":
//   <uuid>/logo-...  <uuid>/cover-...  gallery/<uuid>/<file>
//   portfolio/<uuid>/<file>  shops/<uuid>/<file>
// Regex defensiva: somente caracteres seguros, sem barra inicial, sem "..",
// pelo menos um "/" (precisa de prefixo), sem barra invertida.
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

function sanitizePaths(input: unknown): string[] {
  if (!Array.isArray(input)) return [];
  const out = new Set<string>();
  for (const value of input) {
    if (typeof value !== "string") continue;
    if (isFullUrl(value)) continue;
    if (!isSafeRelativePath(value)) continue;
    out.add(value);
    if (out.size >= MAX_PATHS_PER_REQUEST) break;
  }
  return Array.from(out);
}

function collectPaths(inputs: Array<string | null | undefined>): string[] {
  return sanitizePaths(inputs);
}

export const signShopAssetUrls = createServerFn({ method: "POST" })
  .inputValidator((data: { paths: string[] }) => ({
    paths: sanitizePaths(data?.paths),
  }))
  .handler(async ({ data }): Promise<Record<string, string>> => {
    if (data.paths.length === 0) return {};
    const { signShopAssetPaths } = await import("@/lib/shop-asset-url.server");
    return signShopAssetPaths(data.paths);
  });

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

  const map = await signShopAssetUrls({ data: { paths } });
  return rows.map((row) => ({
    ...row,
    logo_url: applyShopAssetUrl(row.logo_url, map),
    cover_url: applyShopAssetUrl(row.cover_url, map),
  }));
}
