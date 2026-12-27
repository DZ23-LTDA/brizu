import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  DEFAULT_IMAGES,
  fotoDaGestao,
  getBarberAvatar,
  getBlogCover,
} from "@/lib/conteudo/default-images";
import { MARCA } from "@/lib/infra/marca";
import { imagemDaCasa } from "@/lib/media/imagem-da-casa";

const STORAGE = "https://banco.brizu.test";
const ENVIADA = "5a5a5a5a-0000-4000-8000-00000000e2f0/fedcba9876543210fedcba9876543210.webp";

beforeEach(() => vi.stubEnv("VITE_SUPABASE_URL", STORAGE));
afterEach(() => vi.unstubAllEnvs());

describe("só imagem do site ou do Storage", () => {
  it.each([
    "/marketing/capa.webp",
    `${MARCA.origem}/marketing/brizu/sobre-hero.webp`,
    `${STORAGE}/storage/v1/object/sign/blog-covers/a.webp?token=x`,
  ])("aparece: %s", (endereco) => expect(imagemDaCasa(endereco)).toBe(endereco));

  it.each([
    "https://outro.exemplo/foto.jpg",
    "//outro.exemplo/foto.jpg",
    "/\\outro.exemplo/foto.jpg",
    `${STORAGE}.outro.exemplo/foto.jpg`,
    "https://brizu@outro.exemplo/foto.jpg",
    "javascript:alert(1)",
    "",
    null,
  ])("não aparece: %s", (endereco) => expect(imagemDaCasa(endereco)).toBeNull());

  it("a foto que a dona enviou vira endereço do balde público, e link de fora vira o substituto", () => {
    expect(fotoDaGestao(ENVIADA)).toBe(
      `${STORAGE}/storage/v1/object/public/fotos-profissionais/${ENVIADA}`,
    );
    expect(getBarberAvatar({ photo_url: "https://outro.exemplo/a.jpg" })).toBe(
      DEFAULT_IMAGES.BARBER_AVATAR,
    );
    expect(getBlogCover("https://outro.exemplo/a.jpg")).toBe(DEFAULT_IMAGES.BLOG_COVER);
  });
});
