import { jsonLdSeguro } from "@/lib/seo";
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useSuspenseQuery } from "@tanstack/react-query";
import { z } from "zod";

import { supabase } from "@/integrations/supabase/client";
import { PublicLayout } from "@/components/public/public-layout";
import { BlogPostCard, BlogEmptyState, type BlogCardPost } from "@/components/blog/blog-post-card";

const SITE_URL = "https://brizu.com.br";
const BLOG_BRAND = "DZ23_BARBER";

type PostRow = {
  id: string;
  slug: string;
  title: string;
  excerpt: string | null;
  cover_url: string | null;
  author_name: string | null;
  published_at: string | null;
  reading_minutes: number | null;
  category: { slug: string; name: string } | null;
};

type CategoryRow = { id: string; slug: string; name: string };

const blogSearchSchema = z.object({
  category: z.string().optional().catch(""),
});

async function fetchCategories(): Promise<CategoryRow[]> {
  const { data, error } = await supabase
    .from("blog_public_categories" as never)
    .select("id, slug, name")
    .eq("brand", BLOG_BRAND)
    .order("name");
  if (error) throw error;
  return (data ?? []) as CategoryRow[];
}

async function fetchPosts(category?: string): Promise<PostRow[]> {
  let query = supabase
    .from("blog_public_posts" as never)
    .select(
      "id, slug, title, excerpt, cover_url, author_name, published_at, reading_minutes, category",
    )
    .eq("brand", BLOG_BRAND)
    .order("published_at", { ascending: false })
    .limit(50);

  if (category) {
    const { data: selected, error: categoryError } = await supabase
      .from("blog_public_categories" as never)
      .select("id")
      .eq("brand", BLOG_BRAND)
      .eq("slug", category)
      .maybeSingle();
    if (categoryError) throw categoryError;
    if (!selected) return [];
    query = query.eq("category_id", (selected as { id: string }).id);
  }

  const { data, error } = await query;
  if (error) throw error;
  return (data ?? []) as PostRow[];
}

export const Route = createFileRoute("/blog/")({
  validateSearch: (search) => blogSearchSchema.parse(search),
  loaderDeps: ({ search: { category } }) => ({ category }),
  loader: async ({ context: { queryClient }, deps: { category } }) => {
    await Promise.all([
      queryClient.ensureQueryData({
        queryKey: ["blog-categories", BLOG_BRAND],
        queryFn: fetchCategories,
      }),
      queryClient.ensureQueryData({
        queryKey: ["blog-posts", BLOG_BRAND, category],
        queryFn: () => fetchPosts(category),
      }),
    ]);
  },
  head: () => ({
    meta: [
      { title: "Blog Brizu — Gestão, marketing e tendências para negócios de beleza e bem-estar" },
      {
        name: "description",
        content:
          "Conteúdo prático para donos e profissionais de salões, barbearias, estética, bem-estar, fitness e cursos: gestão, marketing, IA, WhatsApp, fidelização e tendências.",
      },
      { property: "og:title", content: "Blog Brizu" },
      {
        property: "og:description",
        content: "Conteúdo prático para negócios de beleza e bem-estar.",
      },
      { property: "og:url", content: `${SITE_URL}/blog` },
      { property: "og:type", content: "website" },
    ],
    links: [{ rel: "canonical", href: `${SITE_URL}/blog` }],
    scripts: [
      {
        type: "application/ld+json",
        children: jsonLdSeguro({
          "@context": "https://schema.org",
          "@type": "Blog",
          name: "Blog Brizu",
          url: `${SITE_URL}/blog`,
          publisher: { "@type": "Organization", name: "Brizu", url: SITE_URL },
        }),
      },
    ],
  }),
  component: BlogIndexPage,
});

function BlogIndexPage() {
  const { category: activeCat } = Route.useSearch();
  const navigate = useNavigate({ from: Route.fullPath });

  const { data: categories } = useSuspenseQuery({
    queryKey: ["blog-categories", BLOG_BRAND],
    queryFn: fetchCategories,
  });

  const { data: posts } = useSuspenseQuery({
    queryKey: ["blog-posts", BLOG_BRAND, activeCat],
    queryFn: () => fetchPosts(activeCat),
  });

  return (
    <PublicLayout
      eyebrow="Blog"
      title="Conhecimento para negócios de beleza e bem-estar"
      subtitle="Guias, cases e tendências para crescer com profissionalismo. Atualizado toda semana."
    >
      {categories.length > 0 ? (
        <div className="mb-8 flex flex-wrap gap-2">
          <CatChip
            active={!activeCat}
            onClick={() => navigate({ search: { category: undefined } })}
            label="Todos"
          />
          {categories.map((c) => (
            <CatChip
              key={c.id}
              active={activeCat === c.slug}
              onClick={() => navigate({ search: { category: c.slug } })}
              label={c.name}
            />
          ))}
        </div>
      ) : null}

      {posts.length === 0 ? (
        <BlogEmptyState />
      ) : (
        <div className="grid gap-6 md:grid-cols-2">
          {posts.map((p) => (
            <BlogPostCard key={p.id} post={toCardPost(p)} />
          ))}
        </div>
      )}
    </PublicLayout>
  );
}

function CatChip({
  active,
  onClick,
  label,
}: {
  active: boolean;
  onClick: () => void;
  label: string;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`rounded-full border px-4 py-1.5 text-xs font-medium transition ${
        active
          ? "border-primary bg-primary text-primary-foreground"
          : "border-border bg-surface text-muted-foreground hover:text-foreground"
      }`}
    >
      {label}
    </button>
  );
}

function toCardPost(p: PostRow): BlogCardPost {
  return {
    id: p.id,
    slug: p.slug,
    title: p.title,
    excerpt: p.excerpt,
    cover_image: p.cover_url,
    category: p.category,
    published_at: p.published_at,
    reading_time_minutes: p.reading_minutes,
    author: p.author_name,
    brand: "DZ23_BARBER",
    vertical: "BARBERSHOP",
  };
}
