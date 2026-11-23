import { createElement, type ComponentType, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";

import { BlogPostCard, type BlogCardPost } from "@/components/blog/blog-post-card";
import { Route as ArticleRoute } from "@/routes/blog.$slug";
import { supabase } from "@/integrations/supabase/client";

vi.mock("@tanstack/react-router", () => ({
  Link: ({ children }: { children: ReactNode }) => createElement("a", {}, children),
  createFileRoute: () => (options: unknown) => ({
    options,
    useLoaderData: () => ({
      ...post,
      content_md: "Conteúdo sintético.",
      category_id: null,
      tags: [],
    }),
  }),
  notFound: () => new Error("not_found"),
}));
vi.mock("@/components/public/public-header", () => ({ PublicHeader: () => null }));
vi.mock("@/components/public/public-footer", () => ({ PublicFooter: () => null }));
vi.mock("@/integrations/supabase/client", () => ({ supabase: { from: vi.fn() } }));

const post: BlogCardPost = {
  id: "editorial-date",
  slug: "editorial-date",
  title: "Data de publicação",
  excerpt: null,
  cover_image: null,
  category: null,
  published_at: "2026-08-26T01:00:00Z",
  reading_time_minutes: null,
  author: null,
};

afterEach(() => vi.restoreAllMocks());

describe("data editorial do cartão do blog", () => {
  it("renderiza o mesmo dia brasileiro em servidores e navegadores de outros fusos", () => {
    // O worker de testes não troca o fuso nativo ao alterar process.env.TZ.
    // Mantém Intl real e varia somente o default do ambiente de cada render.
    let defaultTimeZone = "UTC";
    vi.spyOn(Date.prototype, "toLocaleDateString").mockImplementation(function (
      this: Date,
      locales,
      options,
    ) {
      return new Intl.DateTimeFormat(locales, { timeZone: defaultTimeZone, ...options }).format(
        this,
      );
    });
    const markup = ["UTC", "America/Sao_Paulo", "Asia/Tokyo"].map((timeZone) => {
      defaultTimeZone = timeZone;
      return renderToStaticMarkup(createElement(BlogPostCard, { post }));
    });
    expect(markup[0]).toContain("25 de ago. de 2026");
    expect(new Set(markup).size).toBe(1);
  });

  it("respeita a mudança de dia no fuso editorial e o offset do timestamp", () => {
    const markup = renderToStaticMarkup(
      createElement(BlogPostCard, { post: { ...post, published_at: "2026-08-26T00:00:00-03:00" } }),
    );
    expect(markup).toContain("26 de ago. de 2026");
  });

  it("renderiza o detalhe no mesmo dia editorial sem contador, banco ou provedor no SSR", () => {
    const fetch = vi.spyOn(globalThis, "fetch");
    const article = ArticleRoute.options.component as ComponentType;
    const markup = renderToStaticMarkup(createElement(article));
    expect(markup).toContain("25 de agosto de 2026");
    expect(markup).toContain("Conteúdo sintético.");
    expect(fetch).not.toHaveBeenCalled();
    expect(supabase.from).not.toHaveBeenCalled();
  });

  it.each([null, "data inválida"])("omite data ausente ou inválida: %s", (published_at) => {
    const markup = renderToStaticMarkup(
      createElement(BlogPostCard, { post: { ...post, published_at } }),
    );
    expect(markup).not.toContain("Invalid Date");
    expect(markup).not.toContain("lucide-calendar");
    expect(markup).toContain(post.title);
  });
});
