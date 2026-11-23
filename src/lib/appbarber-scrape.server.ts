/**
 * Server-only helpers to scrape AppBarber profile photos and upload them
 * into the private `shop-assets` bucket. Best-effort: AppBarber sits behind
 * a Vercel anti-bot layer so most requests will return 429/HTML challenge
 * and we silently fall back to DZ23 defaults.
 */
import { isPlaceholderImage } from "@/lib/marketplace-import.functions";
import {
  imageExtensionForMime,
  MEDIA_BUCKET_UPLOAD_LIMIT_BYTES,
  validateImageUploadBytes,
} from "@/lib/media/image-upload-boundary";

const UA = "Mozilla/5.0 (compatible; DZ23-Import/1.0; +https://dz23barber.com.br)";
const MAX_IMAGES = 6;
const MAX_BYTES = MEDIA_BUCKET_UPLOAD_LIMIT_BYTES["shop-assets"];

function extractImageUrls(html: string): string[] {
  const out = new Set<string>();
  const og = html.match(/<meta[^>]+property=["']og:image["'][^>]+content=["']([^"']+)["']/i);
  if (og?.[1]) out.add(og[1]);
  const tw = html.match(/<meta[^>]+name=["']twitter:image["'][^>]+content=["']([^"']+)["']/i);
  if (tw?.[1]) out.add(tw[1]);
  const imgs = html.matchAll(/<img[^>]+src=["']([^"']+\.(?:jpe?g|png|webp))["'][^>]*>/gi);
  for (const m of imgs) out.add(m[1]);
  const direct = html.matchAll(/https?:\/\/[^"'\s)]+\.(?:jpe?g|png|webp)/gi);
  for (const m of direct) out.add(m[0]);
  return Array.from(out);
}

async function fetchWithTimeout(url: string, ms: number): Promise<Response | null> {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), ms);
  try {
    const r = await fetch(url, {
      signal: ctrl.signal,
      headers: { "User-Agent": UA, Accept: "text/html,*/*" },
      redirect: "follow",
    });
    return r;
  } catch {
    return null;
  } finally {
    clearTimeout(t);
  }
}

export type ScrapedPhoto = { storagePath: string; sortOrder: number };

/**
 * Scrape `profileUrl`, download up to MAX_IMAGES real photos, and upload
 * them to `shop-assets/imports/appbarber/<slug>/<i>.<ext>`. Returns the
 * storage paths in order (first = logo, second = cover).
 */
export async function scrapeAndUploadAppBarberPhotos(opts: {
  profileUrl: string;
  slug: string;
}): Promise<ScrapedPhoto[]> {
  const res = await fetchWithTimeout(opts.profileUrl, 8000);
  if (!res || !res.ok) return [];
  const ct = res.headers.get("content-type") ?? "";
  if (!ct.includes("text/html")) return [];
  const html = await res.text();
  const candidates = extractImageUrls(html)
    .filter((u) => /^https?:\/\//i.test(u))
    .filter((u) => !isPlaceholderImage(u));
  if (!candidates.length) return [];

  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  const out: ScrapedPhoto[] = [];
  let i = 0;
  for (const url of candidates.slice(0, MAX_IMAGES * 2)) {
    if (out.length >= MAX_IMAGES) break;
    const img = await fetchWithTimeout(url, 6000);
    if (!img || !img.ok) continue;
    const buf = await img.arrayBuffer();
    if (buf.byteLength === 0 || buf.byteLength > MAX_BYTES) continue;
    let inspected;
    try {
      inspected = validateImageUploadBytes(new Uint8Array(buf), { maxBytes: MAX_BYTES });
    } catch {
      continue;
    }
    const path = `imports/appbarber/${opts.slug}/${i}.${imageExtensionForMime(inspected.mime)}`;
    const { error } = await supabaseAdmin.storage
      .from("shop-assets")
      .upload(path, new Uint8Array(buf), {
        contentType: inspected.mime,
        upsert: true,
      });
    if (error) continue;
    out.push({ storagePath: path, sortOrder: i });
    i++;
  }
  return out;
}
