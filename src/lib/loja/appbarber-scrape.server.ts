/**
 * Server-only helpers to scrape AppBarber profile photos and upload them
 * into the private `shop-assets` bucket. Best-effort: AppBarber sits behind
 * a Vercel anti-bot layer so most requests will return 429/HTML challenge
 * and we silently fall back to DZ23 defaults.
 */
import { lerBytesAte } from "@/lib/infra/corpo-limitado";
import { isPlaceholderImage } from "@/lib/loja/marketplace-import.functions";
import {
  imageExtensionForMime,
  MEDIA_BUCKET_UPLOAD_LIMIT_BYTES,
  validateImageUploadBytes,
} from "@/lib/media/image-upload-boundary";
import { limparMetadados } from "@/lib/media/limpar-metadados";

const UA = "Mozilla/5.0 (compatible; DZ23-Import/1.0; +https://brizu.com.br)";
const MAX_IMAGES = 6;
const MAX_BYTES = MEDIA_BUCKET_UPLOAD_LIMIT_BYTES["shop-assets"];
const MAX_HTML_BYTES = 2 * 1024 * 1024;
const MAX_REDIRECTS = 3;

/** O endereço vem da planilha e o das fotos vem da página: nenhum dos dois escolhe para onde o servidor liga. */
function ehDoAppBarber(url: URL): boolean {
  return (
    url.protocol === "https:" &&
    url.port === "" &&
    url.username === "" &&
    url.password === "" &&
    /(^|\.)appbarber\.com(\.br)?$/.test(url.hostname)
  );
}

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

/** Baixa até `maximo` bytes, conferindo o host em cada redirecionamento. Null = recusado ou falhou. */
async function baixar(
  endereco: string,
  ms: number,
  maximo: number,
): Promise<{ bytes: Uint8Array; tipo: string } | null> {
  try {
    const signal = AbortSignal.timeout(ms);
    let url = new URL(endereco);
    for (let salto = 0; salto <= MAX_REDIRECTS; salto++) {
      if (!ehDoAppBarber(url)) return null;
      const r = await fetch(url, {
        signal,
        headers: { "User-Agent": UA, Accept: "text/html,*/*" },
        redirect: "manual",
      });
      const destino = r.status >= 300 && r.status < 400 ? r.headers.get("location") : null;
      if (destino) {
        await r.body?.cancel();
        url = new URL(destino, url);
        continue;
      }
      if (!r.ok) return null;
      const bytes = await lerBytesAte(r, maximo);
      return bytes && { bytes, tipo: r.headers.get("content-type") ?? "" };
    }
    return null;
  } catch {
    return null;
  }
}

type ScrapedPhoto = { storagePath: string; sortOrder: number };

/**
 * Scrape `profileUrl`, download up to MAX_IMAGES real photos, and upload
 * them to `shop-assets/imports/appbarber/<slug>/<i>.<ext>`. Returns the
 * storage paths in order (first = logo, second = cover).
 */
export async function scrapeAndUploadAppBarberPhotos(opts: {
  profileUrl: string;
  slug: string;
}): Promise<ScrapedPhoto[]> {
  const pagina = await baixar(opts.profileUrl, 8000, MAX_HTML_BYTES);
  if (!pagina?.tipo.includes("text/html")) return [];
  const html = new TextDecoder().decode(pagina.bytes);
  const candidates = extractImageUrls(html)
    .filter((u) => /^https?:\/\//i.test(u))
    .filter((u) => !isPlaceholderImage(u));
  if (!candidates.length) return [];

  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  const out: ScrapedPhoto[] = [];
  let i = 0;
  for (const url of candidates.slice(0, MAX_IMAGES * 2)) {
    if (out.length >= MAX_IMAGES) break;
    const img = await baixar(url, 6000, MAX_BYTES);
    if (!img?.bytes.byteLength) continue;
    let inspected;
    let foto: Uint8Array;
    try {
      inspected = validateImageUploadBytes(img.bytes, { maxBytes: MAX_BYTES });
      foto = limparMetadados(img.bytes);
    } catch {
      continue;
    }
    const path = `imports/appbarber/${opts.slug}/${i}.${imageExtensionForMime(inspected.mime)}`;
    const { error } = await supabaseAdmin.storage.from("shop-assets").upload(path, foto, {
      contentType: inspected.mime,
      upsert: true,
    });
    if (error) continue;
    out.push({ storagePath: path, sortOrder: i });
    i++;
  }
  return out;
}
