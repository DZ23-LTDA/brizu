import { describe, it, expect } from "vitest";
import {
  DEFAULT_IMAGES,
  getShopLogo,
  getShopBanner,
  getBarberAvatar,
  getCustomerAvatar,
  getBlogCover,
} from "@/lib/conteudo/default-images";
import { isPlaceholderImage } from "@/lib/loja/marketplace-import.functions";

describe("default-images getters", () => {
  it("getShopLogo usa logo_url do objeto", () => {
    expect(getShopLogo({ logo_url: "https://x/y.png" })).toBe("https://x/y.png");
  });
  it("getShopLogo cai para placeholder quando ausente/vazio/null", () => {
    expect(getShopLogo({ logo_url: "" })).toBe(DEFAULT_IMAGES.BARBERSHOP_LOGO);
    expect(getShopLogo({ logo_url: null })).toBe(DEFAULT_IMAGES.BARBERSHOP_LOGO);
    expect(getShopLogo(null)).toBe(DEFAULT_IMAGES.BARBERSHOP_LOGO);
  });
  it("getShopBanner prioriza cover_url sobre banner_url", () => {
    expect(getShopBanner({ cover_url: "c.png", banner_url: "b.png" })).toBe("c.png");
    expect(getShopBanner({ cover_url: "", banner_url: "b.png" })).toBe("b.png");
    expect(getShopBanner({})).toBe(DEFAULT_IMAGES.BARBERSHOP_BANNER);
  });
  it("getBarberAvatar / getCustomerAvatar caem para padrão", () => {
    expect(getBarberAvatar({})).toBe(DEFAULT_IMAGES.BARBER_AVATAR);
    expect(getCustomerAvatar({})).toBe(DEFAULT_IMAGES.CUSTOMER_AVATAR);
    expect(getBarberAvatar({ avatar_url: "a.png" })).toBe("a.png");
    expect(getCustomerAvatar({ photo_url: "p.png" })).toBe("p.png");
  });
  it("getBlogCover aceita string direta", () => {
    expect(getBlogCover("x.png")).toBe("x.png");
    expect(getBlogCover(null)).toBe(DEFAULT_IMAGES.BLOG_COVER);
  });
});

describe("isPlaceholderImage (regra de importação: não importar logo AppBarber como foto real)", () => {
  it("detecta logo do AppBarber por URL", () => {
    expect(isPlaceholderImage("https://cdn.appbarber.com/logo.png")).toBe(true);
    expect(isPlaceholderImage("https://x.com/placeholder.png")).toBe(true);
    expect(isPlaceholderImage("https://x.com/no-image.jpg")).toBe(true);
    expect(isPlaceholderImage("https://x.com/sem-foto.jpg")).toBe(true);
    expect(isPlaceholderImage("https://x.com/avatar-default.svg")).toBe(true);
  });
  it("detecta por alt text", () => {
    expect(isPlaceholderImage("https://x.com/foto.jpg", "Logo da barbearia")).toBe(true);
  });
  it("aceita foto real como não-placeholder", () => {
    expect(isPlaceholderImage("https://cdn.x.com/shops/abc/photo-001.jpg", "fachada")).toBe(false);
  });
  it("trata entrada vazia como placeholder", () => {
    expect(isPlaceholderImage("", "")).toBe(true);
    expect(isPlaceholderImage(null, null)).toBe(true);
  });
});
