import { existsSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

import { DEFAULT_IMAGES } from "@/lib/conteudo/default-images";

const repoRoot = process.cwd();

function assetPath(publicPath: string): string {
  return path.join(repoRoot, "public", publicPath.replace(/^\//, ""));
}

describe("default Barber media delivery", () => {
  it("uses the optimized WebP placeholders in code", () => {
    expect(DEFAULT_IMAGES.BARBERSHOP_BANNER).toBe("/defaults/barbershop-banner.webp");
    expect(DEFAULT_IMAGES.BLOG_COVER).toBe("/defaults/blog-cover.webp");
  });

  it("ships both optimized placeholders", () => {
    expect(existsSync(assetPath(DEFAULT_IMAGES.BARBERSHOP_BANNER))).toBe(true);
    expect(existsSync(assetPath(DEFAULT_IMAGES.BLOG_COVER))).toBe(true);
  });

  it("keeps each WebP materially smaller than the compatibility PNG", () => {
    const bannerWebp = statSync(assetPath(DEFAULT_IMAGES.BARBERSHOP_BANNER)).size;
    const bannerPng = statSync(assetPath("/defaults/barbershop-banner.png")).size;
    const blogWebp = statSync(assetPath(DEFAULT_IMAGES.BLOG_COVER)).size;
    const blogPng = statSync(assetPath("/defaults/blog-cover.png")).size;

    expect(bannerWebp).toBeLessThan(bannerPng * 0.2);
    expect(blogWebp).toBeLessThan(blogPng * 0.2);
  });

  it("avatar padrão do cliente: o código usa o WebP, que existe, é WebP de verdade e é bem menor que o PNG", () => {
    expect(DEFAULT_IMAGES.CUSTOMER_AVATAR).toBe("/defaults/customer-avatar.webp");
    const arquivo = assetPath(DEFAULT_IMAGES.CUSTOMER_AVATAR);
    expect(existsSync(arquivo)).toBe(true);
    const cabecalho = readFileSync(arquivo).subarray(0, 12);
    expect(cabecalho.subarray(0, 4).toString("ascii")).toBe("RIFF");
    expect(cabecalho.subarray(8, 12).toString("ascii")).toBe("WEBP");
    // o PNG antigo continua publicado: uma linha antiga do banco pode apontar para ele
    const png = statSync(assetPath("/defaults/customer-avatar.png")).size;
    expect(statSync(arquivo).size).toBeLessThan(png * 0.2);
  });
});
