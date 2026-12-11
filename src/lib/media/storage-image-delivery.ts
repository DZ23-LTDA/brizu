/**
 * Profiles passed to Supabase Storage's signed render/image endpoint. Omitting
 * `format` lets Storage negotiate a modern format such as WebP. Callers must
 * retain the original signed-url fallback because a self-hosted Storage server
 * can be intentionally deployed without the image transformer.
 */
export const IMAGE_DELIVERY_PROFILES = {
  "shop-assets": { width: 1280, height: 1280, resize: "contain", quality: 80 },
  "catalog-media": { width: 960, height: 720, resize: "cover", quality: 78 },
  "before-after": { width: 1600, height: 1600, resize: "contain", quality: 82 },
  "blog-covers": { width: 1600, height: 900, resize: "cover", quality: 78 },
} as const;

export type ImageDeliveryBucket = keyof typeof IMAGE_DELIVERY_PROFILES;
type Transform = (typeof IMAGE_DELIVERY_PROFILES)[ImageDeliveryBucket];

type SignResult = Promise<{
  data: { signedUrl?: string | null } | null;
  error: unknown | null;
}>;

export type ImageSigningStorage = {
  from(bucket: string): {
    createSignedUrl(
      path: string,
      expiresIn: number,
      options?: { transform?: Transform },
    ): SignResult;
  };
};

export type OptimizedImageUrlMap = Readonly<Record<string, string>>;

/**
 * Uses Storage render/image with a deliberate profile. A self-hosted Storage
 * deployment may not have imgproxy enabled, so only a failed transform request
 * falls back to the original private object URL. Both branches stay signed and
 * retain exactly the caller-provided expiration.
 */
export async function createOptimizedSignedImageUrl(input: {
  storage: ImageSigningStorage;
  bucket: ImageDeliveryBucket;
  path: string;
  expiresIn: number;
}): Promise<string | null> {
  const api = input.storage.from(input.bucket);
  try {
    const transformed = await api.createSignedUrl(input.path, input.expiresIn, {
      transform: IMAGE_DELIVERY_PROFILES[input.bucket],
    });
    if (transformed.data?.signedUrl) return transformed.data.signedUrl;
  } catch {
    // The untransformed signed URL below is the documented compatibility path.
  }

  try {
    const original = await api.createSignedUrl(input.path, input.expiresIn);
    return original.data?.signedUrl ?? null;
  } catch {
    return null;
  }
}

/**
 * Bounded server-side signing for galleries and catalogue pages. Storage's
 * batch signing endpoint has no transform parameter, so each object must use
 * the transform-aware endpoint. The small worker pool prevents a page of
 * images from creating an unbounded fan-out to Storage.
 */
export async function createOptimizedSignedImageUrlMap(input: {
  storage: ImageSigningStorage;
  bucket: ImageDeliveryBucket;
  paths: readonly string[];
  expiresIn: number;
  maxConcurrency?: number;
}): Promise<OptimizedImageUrlMap> {
  const paths = Array.from(
    new Set(input.paths.filter((path) => typeof path === "string" && path.length > 0)),
  );
  const requestedConcurrency = input.maxConcurrency ?? 8;
  const maxConcurrency = Number.isFinite(requestedConcurrency)
    ? Math.max(1, Math.min(8, Math.floor(requestedConcurrency)))
    : 8;
  const result: Record<string, string> = {};
  let cursor = 0;

  async function worker() {
    while (cursor < paths.length) {
      const index = cursor++;
      const path = paths[index];
      if (!path) continue;
      const signedUrl = await createOptimizedSignedImageUrl({
        storage: input.storage,
        bucket: input.bucket,
        path,
        expiresIn: input.expiresIn,
      });
      if (signedUrl) result[path] = signedUrl;
    }
  }

  await Promise.all(Array.from({ length: Math.min(maxConcurrency, paths.length) }, worker));
  return result;
}
