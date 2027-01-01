import { valorEntreAspas } from "@/lib/comum/busca-segura";
import { logger } from "@/lib/infra/logger";
import { createOptimizedSignedImageUrlMap } from "@/lib/media/storage-image-delivery";
/**
 * Server-only helpers for resolving shop logo/cover URLs.
 *
 * SEGURANÇA: o bucket `shop-assets` é privado. Os signed URLs gerados aqui
 * só são liberados quando o path solicitado é EXATAMENTE igual ao
 * `logo_url`/`cover_url` registrado em `public.shops` para uma loja que está
 * publicamente visível no marketplace (`marketplace_visible = true`; o perfil
 * grátis fica no ar com qualquer plano) E o arquivo é DESTA loja. Conhecer um path válido não é
 * suficiente: o relacionamento precisa existir no banco, e gravar como logo o arquivo
 * de outra loja (inclusive de uma oculta) não o torna público (R64).
 */

const SIGNED_TTL_SECONDS = 60 * 60 * 24 * 7;
const BUCKET = "shop-assets";
const MAX_PATHS_PER_REQUEST = 100;
const MAX_PATH_LENGTH = 512;
// Caminho simples, como no banco (20261124003387): nenhuma pasta "." ou "..", sem barra dupla nem codificada.
const SAFE_PATH = /^[A-Za-z0-9_-]+(?:\/[A-Za-z0-9_-][A-Za-z0-9._-]*)+$/;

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

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/**
 * O arquivo é da loja? A mesma régua do banco (private.brizu_arquivo_da_loja, 20261124003387):
 * `<id>/...`, `gallery/<id>/...` ou a foto da importação, em `imports/appbarber/<slug>/`.
 */
function arquivoDaLoja(path: string, loja: { id: string; slug: string | null }): boolean {
  const partes = path.split("/");
  const dono = partes[0] === "gallery" ? partes[1] : partes[0];
  if (dono && UUID.test(dono)) return dono.toLowerCase() === loja.id.toLowerCase();
  return !!loja.slug && path.startsWith(`imports/appbarber/${loja.slug}/`);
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
 * logo/cover de uma loja publicamente visível no marketplace e que são dela.
 */
async function filterPubliclyAuthorizedPaths(paths: string[]): Promise<string[]> {
  if (paths.length === 0) return [];
  try {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data, error } = await supabaseAdmin
      .from("shops")
      .select("id, slug, logo_url, cover_url")
      .eq("marketplace_visible", true)
      .or(
        // Match exato em logo_url OU cover_url. valorEntreAspas escapa " e \ com
        // barra invertida (a regra do PostgREST); dobrar a aspa não a neutraliza.
        [
          `logo_url.in.(${paths.map((p) => valorEntreAspas(p)).join(",")})`,
          `cover_url.in.(${paths.map((p) => valorEntreAspas(p)).join(",")})`,
        ].join(","),
      );
    if (error) {
      logger.error("[shop-asset-url] auth lookup error", error);
      return [];
    }
    const allowed = new Set<string>();
    for (const loja of data ?? []) {
      for (const path of [loja.logo_url, loja.cover_url]) {
        if (path && paths.includes(path) && arquivoDaLoja(path, loja)) allowed.add(path);
      }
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

function applyShopAssetUrl(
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
  // sem nenhum caminho aceito, o recusado também sai vazio: nunca vai cru para o navegador
  const map = await signShopAssetPaths(paths);
  return rows.map((row) => ({
    ...row,
    logo_url: applyShopAssetUrl(row.logo_url, map),
    cover_url: applyShopAssetUrl(row.cover_url, map),
  }));
}
