import { supabase } from "@/integrations/supabase/client";
import { imagemDaCasa } from "@/lib/media/imagem-da-casa";
import { createOptimizedSignedImageUrl } from "@/lib/media/storage-image-delivery";

/**
 * Resolve a stored image reference into a renderable URL.
 * - If storage_path is set, generate a signed URL against the private bucket.
 * - Otherwise the legacy URL, only when it is ours: the browser blocks images from other sites.
 */
async function resolvePhotoUrl(opts: {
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
  return imagemDaCasa(opts.url) ?? "";
}

export async function resolveMany<T extends { storage_path?: string | null; url?: string | null }>(
  rows: T[],
): Promise<(T & { resolvedUrl: string })[]> {
  return Promise.all(rows.map(async (r) => ({ ...r, resolvedUrl: await resolvePhotoUrl(r) })));
}
