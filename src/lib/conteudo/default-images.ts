/**
 * PR-047 / PR-049 — Sistema Global de Imagens Padrão DZ23 Barber.
 *
 * Helpers puramente visuais: nunca tocam Storage/RLS/signed URLs.
 * Se o registro não tiver imagem cadastrada (null, undefined ou string vazia),
 * devolvemos um placeholder premium servido a partir de /public/defaults.
 *
 * PR-049 adiciona variantes AVIF + WebP para reduzir LCP/bandwidth e
 * expõe `getPictureSources()` para uso com <ResponsiveImage> / <picture>.
 */
import type { SyntheticEvent } from "react";
import { urlDaFotoPropria } from "@/lib/conta/foto-de-perfil-url";
import { imagemDaCasa } from "@/lib/media/imagem-da-casa";

export const DEFAULT_IMAGES = {
  BARBERSHOP_LOGO: "/defaults/barbershop-logo.png",
  BARBERSHOP_BANNER: "/defaults/barbershop-banner.webp",
  BARBER_AVATAR: "/defaults/barber-avatar.png",
  CUSTOMER_AVATAR: "/defaults/customer-avatar.webp",
  BLOG_COVER: "/defaults/blog-cover.webp",
} as const;

type MaybeUrl = string | null | undefined;

function isValid(url: MaybeUrl): url is string {
  return typeof url === "string" && url.trim().length > 0;
}

function pick(url: MaybeUrl, fallback: string): string {
  return isValid(url) ? url : fallback;
}

// ---------- Shape helpers (aceitam objeto OU string direta) ----------

type ShopLike =
  | {
      logo_url?: MaybeUrl;
      cover_url?: MaybeUrl;
      banner_url?: MaybeUrl;
    }
  | MaybeUrl;

type PersonLike =
  | {
      avatar_url?: MaybeUrl;
      photo_url?: MaybeUrl;
    }
  | MaybeUrl;

function readShop(shop: ShopLike, key: "logo_url" | "cover_url" | "banner_url"): MaybeUrl {
  if (shop == null) return null;
  if (typeof shop === "string") return shop;
  return shop[key];
}

function readPerson(person: PersonLike): MaybeUrl {
  if (person == null) return null;
  if (typeof person === "string") return person;
  return person.avatar_url ?? person.photo_url;
}

// ---------- Public getters ----------

export function getShopLogo(shop: ShopLike): string {
  return pick(readShop(shop, "logo_url"), DEFAULT_IMAGES.BARBERSHOP_LOGO);
}

export function getShopBanner(shop: ShopLike): string {
  const cover = readShop(shop, "cover_url");
  if (isValid(cover)) return cover;
  const banner = readShop(shop, "banner_url");
  return pick(banner, DEFAULT_IMAGES.BARBERSHOP_BANNER);
}

/** `photo_url`: caminho da foto que a dona ou a sócia enviou; o que sobrou de link de outro site não aparece. */
export function fotoDaGestao(photoUrl: unknown): string | null {
  return urlDaFotoPropria(photoUrl) ?? imagemDaCasa(photoUrl);
}

export function getBarberAvatar(professional: PersonLike): string {
  return pick(fotoDaGestao(readPerson(professional)), DEFAULT_IMAGES.BARBER_AVATAR);
}

export function getCustomerAvatar(customer: PersonLike): string {
  return pick(readPerson(customer), DEFAULT_IMAGES.CUSTOMER_AVATAR);
}

export function getBlogCover(cover: MaybeUrl): string {
  return pick(imagemDaCasa(cover), DEFAULT_IMAGES.BLOG_COVER);
}

// ---------- onError fallbacks ----------

function makeErrorHandler(fallback: string) {
  return (event: SyntheticEvent<HTMLImageElement>) => {
    const img = event.currentTarget;
    if (img.src.endsWith(fallback)) return; // já é o fallback — evita loop
    img.src = fallback;
  };
}

export const handleShopLogoError = makeErrorHandler(DEFAULT_IMAGES.BARBERSHOP_LOGO);
export const handleShopBannerError = makeErrorHandler(DEFAULT_IMAGES.BARBERSHOP_BANNER);
export const handleBarberAvatarError = makeErrorHandler(DEFAULT_IMAGES.BARBER_AVATAR);
export const handleCustomerAvatarError = makeErrorHandler(DEFAULT_IMAGES.CUSTOMER_AVATAR);
export const handleBlogCoverError = makeErrorHandler(DEFAULT_IMAGES.BLOG_COVER);

// ---------- PR-049 — <picture> sources ----------

/*
 * `PictureSources` / `getPictureSources` saíram para `@/lib/conteudo/picture-sources`,
 * módulo genérico compartilhado com o DZ23 Beleza. Reexportados aqui para não
 * quebrar quem já importava deste arquivo.
 */
export { type PictureSources } from "@/lib/conteudo/picture-sources";
