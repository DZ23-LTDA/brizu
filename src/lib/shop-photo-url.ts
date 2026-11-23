import { supabase } from "@/integrations/supabase/client";
import { createOptimizedSignedImageUrl } from "@/lib/media/storage-image-delivery";

/**
 * Resolve a stored image reference into a renderable URL.
 * - If storage_path is set, generate a signed URL against the private bucket.
 * - Otherwise return the legacy external URL.
 */
export async function resolvePhotoUrl(opts: {
  storage_path?: string | null;
  url?: string | null;
}): Promise<string> {
  if (opts.storage_path) {
    const signedUrl = await createOptimizedSignedImageUrl({
      storage: supabase.storage,
      bucket: "shop-assets",
      path: opts.storage_path,
      expiresIn: 60 * 60 * 24 * 7,
    });
    if (signedUrl) return signedUrl;
  }
  return opts.url ?? "";
}

export async function resolveMany<T extends { storage_path?: string | null; url?: string | null }>(
  rows: T[],
): Promise<(T & { resolvedUrl: string })[]> {
  return Promise.all(rows.map(async (r) => ({ ...r, resolvedUrl: await resolvePhotoUrl(r) })));
}
