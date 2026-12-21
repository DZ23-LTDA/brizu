import { PUBLIC_BLOG_BRAND } from "@/lib/contracts/blog.contract";
import { jsonLdSeguro, seoMeta } from "@/lib/conteudo/seo";
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { buscaDoBlog } from "@/lib/comum/buscas-das-rotas";

import { carregarSupabase } from "@/integrations/supabase/client-sob-demanda";
import { PublicLayout } from "@/components/public/public-layout";
import { BlogPostCard, BlogEmptyState, type BlogCardPost } from "@/components/blog/blog-post-card";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { MARCA } from "@/lib/infra/marca";
import { PUBLIC_BRANDS } from "@/lib/conteudo/discoverability";

// renderizado nos dois lados: endereço fixo da marca, não o do ambiente
const SITE_URL = MARCA.origem;
const BLOG_BRAND = PUBLIC_BLOG_BRAND;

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

async function fetchCategories(): Promise<CategoryRow[]> {
  const supabase = await carregarSupabase();
  const { data, error } = await supabase
    .from("blog_public_categories" as never)
    .select("id, slug, name")
    .eq("brand", BLOG_BRAND)
    .order("name");
  if (error) throw error;
  return (data ?? []) as CategoryRow[];
}

async function fetchPosts(category?: string): Promise<PostRow[]> {
  const supabase = await carregarSupabase();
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
  validateSearch: (search) => buscaDoBlog.parse(search),
  loaderDeps: ({ search: { category } }) => ({ category }),
  // O cache do React Query não vai do servidor para o navegador: o que a página
  // precisa na hidratação viaja como dado do loader. Antes, o componente
  // suspendia na hidratação e a página inteira (cabeçalho junto) sumia enquanto
  // o navegador buscava tudo de novo.
  loader: async ({ context: { queryClient }, deps: { category } }) => {
    const categorias = {
      queryKey: ["blog-categories", BLOG_BRAND],
      queryFn: fetchCategories,
    };
    const artigos = {
      queryKey: ["blog-posts", BLOG_BRAND, category],
      queryFn: () => fetchPosts(category),
    };
    if (typeof window !== "undefined") {
      // navegação no navegador: não espera; o casco aparece na hora e só a
      // lista mostra o esqueleto. Erro aqui fica para a consulta do componente.
      void queryClient.prefetchQuery(categorias);
      void queryClient.prefetchQuery(artigos);
      return null;
    }
    const [categories, posts] = await Promise.all([
      queryClient.ensureQueryData(categorias),
      queryClient.ensureQueryData(artigos),
    ]);
    return { category, categories, posts };
  },
  head: () => ({
    ...seoMeta({
      title: "Blog Brizu — Gestão, marketing e tendências para negócios de beleza e bem-estar",
      description:
        "Conteúdo prático para donos e profissionais de salões, barbearias, estética, bem-estar, fitness e cursos: gestão, marketing, IA, WhatsApp, fidelização e tendências.",
      path: "/blog",
    }),
    scripts: [
      {
        type: "application/ld+json",
        children: jsonLdSeguro({
          "@context": "https://schema.org",
          "@type": "Blog",
          name: "Blog Brizu",
          url: `${SITE_URL}/blog`,
          inLanguage: "pt-BR",
          publisher: {
            "@type": "Organization",
            name: "Brizu",
            url: SITE_URL,
            logo: { "@type": "ImageObject", url: `${SITE_URL}${PUBLIC_BRANDS.barber.logoPath}` },
          },
        }),
      },
    ],
  }),
  component: BlogIndexPage,
});

function BlogIndexPage() {
  const { category: activeCat } = Route.useSearch();
  const navigate = useNavigate({ from: Route.fullPath });

  const inicial = Route.useLoaderData();

  const categorias = useQuery({
    queryKey: ["blog-categories", BLOG_BRAND],
    queryFn: fetchCategories,
    initialData: inicial?.categories,
  });

  const artigos = useQuery({
    queryKey: ["blog-posts", BLOG_BRAND, activeCat],
    queryFn: () => fetchPosts(activeCat),
    // só vale para a categoria que o servidor renderizou
    initialData: inicial && inicial.category === activeCat ? inicial.posts : undefined,
  });

  return (
    <PublicLayout
      eyebrow="Blog"
      title="Conhecimento para negócios de beleza e bem-estar"
      subtitle="Guias, cases e tendências para crescer com profissionalismo. Atualizado toda semana."
    >
      {categorias.isPending ? (
        <div aria-hidden="true" className="mb-8 flex flex-wrap gap-2">
          {[0, 1, 2, 3].map((i) => (
            <Skeleton key={i} className="h-7 w-24 rounded-full" />
          ))}
        </div>
      ) : categorias.data === undefined ? (
        <div role="alert" className="mb-8 flex flex-wrap items-center gap-3">
          <p className="text-sm text-muted-foreground">
            Não deu para carregar os filtros por categoria.
          </p>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => void categorias.refetch()}
            disabled={categorias.isFetching}
          >
            {categorias.isFetching ? "Tentando…" : "Tentar de novo"}
          </Button>
        </div>
      ) : categorias.data.length > 0 ? (
        // com dados em mãos, uma atualização que falhou não esconde os filtros
        <div className="mb-8 flex flex-wrap gap-2">
          <CatChip
            active={!activeCat}
            onClick={() => navigate({ search: { category: undefined } })}
            label="Todos"
          />
          {categorias.data.map((c) => (
            <CatChip
              key={c.id}
              active={activeCat === c.slug}
              onClick={() => navigate({ search: { category: c.slug } })}
              label={c.name}
            />
          ))}
        </div>
      ) : null}

      <ListaDeArtigos
        // erro só bloqueia sem dados: uma atualização que falhou (reconexão)
        // mantém a lista que já estava na tela
        estado={artigos.isPending ? "carregando" : artigos.data === undefined ? "erro" : "pronto"}
        posts={artigos.data ?? []}
        tentarDeNovo={() => void artigos.refetch()}
        tentando={artigos.isFetching}
      />
    </PublicLayout>
  );
}

function ListaDeArtigos({
  estado,
  posts,
  tentarDeNovo,
  tentando,
}: {
  estado: "carregando" | "erro" | "pronto";
  posts: PostRow[];
  tentarDeNovo: () => void;
  tentando: boolean;
}) {
  if (estado === "carregando") {
    return (
      <div aria-busy="true" data-testid="blog-carregando" className="grid gap-6 md:grid-cols-2">
        <span className="sr-only" role="status">
          Carregando artigos
        </span>
        {[0, 1, 2, 3].map((i) => (
          <div key={i} aria-hidden="true" className="space-y-3">
            <Skeleton className="aspect-[16/9] w-full" />
            <Skeleton className="h-5 w-3/4" />
            <Skeleton className="h-4 w-full" />
          </div>
        ))}
      </div>
    );
  }
  if (estado === "erro") {
    return (
      <div role="alert" className="flex flex-col items-center gap-3 p-10 text-center">
        <p className="text-sm text-muted-foreground">
          Não deu para carregar os artigos agora. Confira sua conexão e tente de novo.
        </p>
        <Button type="button" variant="outline" onClick={tentarDeNovo} disabled={tentando}>
          {tentando ? "Tentando…" : "Tentar de novo"}
        </Button>
      </div>
    );
  }
  if (posts.length === 0) return <BlogEmptyState />;
  return (
    <div className="grid gap-6 md:grid-cols-2">
      {posts.map((p) => (
        <BlogPostCard key={p.id} post={toCardPost(p)} />
      ))}
    </div>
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
    brand: PUBLIC_BLOG_BRAND,
    vertical: "BARBERSHOP",
  };
}
