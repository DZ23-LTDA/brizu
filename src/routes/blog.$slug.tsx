import { PUBLIC_BLOG_BRAND } from "@/lib/contracts/blog.contract";
import { DEFAULT_TZ } from "@/lib/comum/datetime";
import { jsonLdSeguro } from "@/lib/conteudo/seo";
import { TRIAL_LABEL } from "@/lib/financeiro/billing/trial";
import { createFileRoute, Link, notFound } from "@tanstack/react-router";
import { useEffect, useState, type FormEvent } from "react";
import ReactMarkdown from "react-markdown";
import { Calendar, Clock, Tag as TagIcon, ArrowLeft, Share2 } from "lucide-react";
import { toast } from "sonner";

import { carregarSupabase } from "@/integrations/supabase/client-sob-demanda";
import { PublicHeader } from "@/components/public/public-header";
import { PublicFooter } from "@/components/public/public-footer";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { handleBlogCoverError, getBlogCover } from "@/lib/conteudo/default-images";
import { ResponsiveImage } from "@/components/ui/responsive-image";
import { articleJsonLd, PUBLIC_BRANDS } from "@/lib/conteudo/discoverability";
import { MARCA } from "@/lib/infra/marca";

// renderizado nos dois lados: endereço fixo da marca (MARCA.origem), não o do
// ambiente. Usado direto, sem constante local: uma constante que o head e o
// componente dividem leva o PostShell (cabeçalho e rodapé públicos) para o pacote
// de entrada de todas as páginas.

type PostDetail = {
  id: string;
  slug: string;
  title: string;
  excerpt: string | null;
  content_md: string;
  cover_url: string | null;
  og_image_url: string | null;
  seo_title: string | null;
  seo_description: string | null;
  author_name: string | null;
  published_at: string | null;
  updated_at: string | null;
  reading_minutes: number | null;
  category_id: string | null;
  category: { slug: string; name: string } | null;
  tags: { tag: { slug: string; name: string } }[];
};

async function fetchPost(slug: string): Promise<PostDetail> {
  const supabase = await carregarSupabase();
  const { data, error } = await supabase
    .from("blog_public_posts" as never)
    .select(
      `id, slug, title, excerpt, content_md, cover_url, og_image_url,
       seo_title, seo_description, author_name, published_at, updated_at, reading_minutes,
       category_id, category, tags`,
    )
    .eq("slug", slug)
    .eq("brand", PUBLIC_BLOG_BRAND)
    .maybeSingle();
  if (error || !data) throw notFound();
  return data as unknown as PostDetail;
}

export const Route = createFileRoute("/blog/$slug")({
  loader: ({ params }) => fetchPost(params.slug),
  head: ({ params, loaderData }) => {
    const post = loaderData;
    if (!post) {
      return {
        meta: [{ title: "Artigo — Blog Brizu" }],
        links: [{ rel: "canonical", href: `${MARCA.origem}/blog/${params.slug}` }],
      };
    }
    const url = `${MARCA.origem}/blog/${post.slug}`;
    const title = post.seo_title ?? post.title;
    const description = post.seo_description ?? post.excerpt ?? "Artigo do blog Brizu.";
    const rawImage = getBlogCover(post.og_image_url ?? post.cover_url);
    const image = new URL(rawImage, MARCA.origem).toString();
    return {
      meta: [
        { title: `${title} — Blog Brizu` },
        { name: "description", content: description },
        { property: "og:title", content: title },
        { property: "og:description", content: description },
        { property: "og:url", content: url },
        { property: "og:type", content: "article" },
        { property: "og:image", content: image },
        { name: "twitter:card", content: "summary_large_image" },
        { name: "twitter:title", content: title },
        { name: "twitter:description", content: description },
        { name: "twitter:image", content: image },
        ...(post.author_name ? [{ name: "author", content: post.author_name } as const] : []),
      ],
      links: [{ rel: "canonical", href: url }],
      scripts: [
        {
          type: "application/ld+json",
          children: jsonLdSeguro(
            articleJsonLd({
              brand: PUBLIC_BRANDS.barber,
              headline: title,
              description,
              url,
              datePublished: post.published_at,
              dateModified: post.updated_at,
              image,
              authorName: post.author_name,
            }),
          ),
        },
        {
          type: "application/ld+json",
          children: jsonLdSeguro({
            "@context": "https://schema.org",
            "@type": "BreadcrumbList",
            itemListElement: [
              { "@type": "ListItem", position: 1, name: "Home", item: MARCA.origem },
              { "@type": "ListItem", position: 2, name: "Blog", item: `${MARCA.origem}/blog` },
              { "@type": "ListItem", position: 3, name: title, item: url },
            ],
          }),
        },
      ],
    };
  },
  component: BlogPostPage,
  notFoundComponent: () => (
    <PostShell>
      <Card className="p-10 text-center">
        <h1 className="text-2xl font-bold">Artigo não encontrado</h1>
        <p className="mt-2 text-sm text-muted-foreground">
          O conteúdo pode ter sido movido ou arquivado.
        </p>
        <Link
          to="/blog"
          className="mt-6 inline-flex items-center gap-2 text-sm font-semibold text-primary hover:underline"
        >
          <ArrowLeft className="h-4 w-4" /> Voltar para o blog
        </Link>
      </Card>
    </PostShell>
  ),
  errorComponent: () => (
    <PostShell>
      <Card className="p-10 text-center">
        <h1 className="text-2xl font-bold">Erro ao carregar artigo</h1>
        <Link
          to="/blog"
          className="mt-6 inline-flex items-center gap-2 text-sm font-semibold text-primary hover:underline"
        >
          <ArrowLeft className="h-4 w-4" /> Voltar para o blog
        </Link>
      </Card>
    </PostShell>
  ),
});

function PostShell({ children }: { children: React.ReactNode }) {
  return (
    <div className="min-h-screen bg-background flex flex-col">
      <PublicHeader />
      <main className="flex-1 mx-auto w-full max-w-3xl px-4 py-12">{children}</main>
      <PublicFooter />
    </div>
  );
}

function BlogPostPage() {
  const post = Route.useLoaderData();
  const [related, setRelated] = useState<{ id: string; slug: string; title: string }[]>([]);

  useEffect(() => {
    // Public clients cannot execute the privileged view counter RPC.
    void fetch(`/api/public/blog/${encodeURIComponent(post.slug)}`, { method: "POST" }).catch(
      () => undefined,
    );
  }, [post.slug]);

  useEffect(() => {
    // artigo novo começa sem a lista do anterior
    setRelated([]);
    if (!post.category_id) return;
    // outro artigo abriu antes da resposta: esta não vale mais
    let valeAinda = true;
    void carregarSupabase()
      .then((supabase) =>
        supabase
          .from("blog_public_posts" as never)
          .select("id, slug, title")
          .eq("brand", PUBLIC_BLOG_BRAND)
          .eq("category_id", post.category_id as string)
          .neq("slug", post.slug)
          .order("published_at", { ascending: false })
          .limit(3)
          .then(({ data }) => {
            if (valeAinda) setRelated((data ?? []) as typeof related);
          }),
      )
      .catch(() => {
        // relacionados são extra: sem o cliente, o artigo fica sem a lista
      });
    return () => {
      valeAinda = false;
    };
  }, [post.slug, post.category_id]);

  const date = post.published_at
    ? new Date(post.published_at).toLocaleDateString("pt-BR", {
        day: "2-digit",
        month: "long",
        year: "numeric",
        timeZone: DEFAULT_TZ,
      })
    : "";

  async function share() {
    const url = `${MARCA.origem}/blog/${post.slug}`;
    if (typeof navigator !== "undefined" && "share" in navigator) {
      try {
        await navigator.share({ title: post.title, text: post.excerpt ?? "", url });
        return;
      } catch {
        // user cancelled — fall through to clipboard
      }
    }
    await navigator.clipboard.writeText(url);
    toast.success("Link copiado!");
  }

  return (
    <PostShell>
      <nav aria-label="Breadcrumb" className="mb-6 text-sm text-muted-foreground">
        <ol className="flex flex-wrap items-center gap-1.5">
          <li>
            <Link to="/" className="hover:text-foreground">
              Home
            </Link>
          </li>
          <li aria-hidden="true">›</li>
          <li>
            <Link to="/blog" className="hover:text-foreground">
              Blog
            </Link>
          </li>
          {post.category ? (
            <>
              <li aria-hidden="true">›</li>
              <li className="truncate">{post.category.name}</li>
            </>
          ) : null}
        </ol>
      </nav>

      <article>
        {post.category ? (
          <Badge variant="secondary" className="mb-4 inline-flex items-center gap-1">
            <TagIcon className="h-3 w-3" />
            {post.category.name}
          </Badge>
        ) : null}

        <h1 className="text-3xl md:text-5xl font-extrabold tracking-tight leading-tight">
          {post.title}
        </h1>

        {post.excerpt ? <p className="mt-4 text-lg text-muted-foreground">{post.excerpt}</p> : null}

        <div className="mt-6 flex flex-wrap items-center gap-4 text-sm text-muted-foreground">
          {post.author_name ? (
            <span>
              por <strong className="text-foreground">{post.author_name}</strong>
            </span>
          ) : null}
          {date ? (
            <span className="inline-flex items-center gap-1">
              <Calendar className="h-3.5 w-3.5" />
              {date}
            </span>
          ) : null}
          {post.reading_minutes ? (
            <span className="inline-flex items-center gap-1">
              <Clock className="h-3.5 w-3.5" />
              {post.reading_minutes} min de leitura
            </span>
          ) : null}
          <Button size="sm" variant="ghost" onClick={share} className="ml-auto h-8">
            <Share2 className="h-3.5 w-3.5 mr-1" /> Compartilhar
          </Button>
        </div>

        <ResponsiveImage
          src={getBlogCover(post.cover_url)}
          alt={post.title}
          width={1600}
          height={900}
          priority
          onError={handleBlogCoverError}
          className="mt-8 aspect-[16/9] w-full rounded-xl object-cover border border-border"
        />

        <div className="prose prose-neutral dark:prose-invert mt-10 max-w-none">
          <ReactMarkdown>{post.content_md}</ReactMarkdown>
        </div>

        {post.tags && post.tags.length > 0 ? (
          <div className="mt-10 flex flex-wrap gap-2 border-t border-border pt-6">
            {post.tags.map((entry: { tag: { slug: string; name: string } | null }) =>
              entry.tag ? (
                <Badge key={entry.tag.slug} variant="outline">
                  #{entry.tag.name}
                </Badge>
              ) : null,
            )}
          </div>
        ) : null}
      </article>

      <NewsletterCTA />

      <div className="mt-12 rounded-xl border border-border bg-surface p-6">
        <h2 className="text-xl font-bold">Gostou? Comece grátis no Brizu</h2>
        <p className="mt-2 text-sm text-muted-foreground">
          {TRIAL_LABEL} grátis, sem cartão. Agenda, sinal via Pix e lembretes no WhatsApp para sua
          empresa.
        </p>
        <div className="mt-4 flex flex-wrap gap-3">
          <Link
            to="/planos"
            className="inline-flex h-10 items-center rounded-md bg-primary px-5 text-sm font-semibold text-primary-foreground hover:bg-primary/90"
          >
            Ver planos
          </Link>
          <Link
            to="/sou-cliente"
            className="inline-flex h-10 items-center rounded-md border border-border px-5 text-sm font-semibold hover:bg-background"
          >
            Ver estabelecimentos
          </Link>
        </div>
      </div>

      {related.length > 0 ? (
        <aside className="mt-12">
          <h2 className="text-lg font-bold">Leia também</h2>
          <ul className="mt-4 space-y-2">
            {related.map((r) => (
              <li key={r.id}>
                <Link
                  to="/blog/$slug"
                  params={{ slug: r.slug }}
                  className="block rounded-lg border border-border bg-surface px-4 py-3 text-sm hover:border-primary hover:bg-background"
                >
                  {r.title}
                </Link>
              </li>
            ))}
          </ul>
        </aside>
      ) : null}

      <div className="mt-12">
        <Link
          to="/blog"
          className="inline-flex items-center gap-2 text-sm font-semibold text-muted-foreground hover:text-foreground"
        >
          <ArrowLeft className="h-4 w-4" /> Voltar para o blog
        </Link>
      </div>
    </PostShell>
  );
}

function NewsletterCTA() {
  const [email, setEmail] = useState("");
  const [loading, setLoading] = useState(false);
  const [done, setDone] = useState(false);

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    if (!email) return;
    setLoading(true);
    // falha ao baixar o cliente (ou do transporte) é erro de envio, nunca sucesso,
    // e não deixa o botão preso
    const resposta = await carregarSupabase()
      .then((supabase) =>
        supabase
          .from("newsletter_subscribers")
          .insert({ email: email.trim().toLowerCase(), source: "blog", confirmed: false }),
      )
      .catch(() => null);
    setLoading(false);
    if (!resposta) {
      toast.error("Não foi possível inscrever. Tente novamente.");
      return;
    }
    const { error } = resposta;
    if (error && !error.message.includes("duplicate")) {
      toast.error("Não foi possível inscrever. Tente novamente.");
      return;
    }
    setDone(true);
    toast.success("Inscrição confirmada! 🎉");
  }

  return (
    <section className="mt-12 rounded-xl border border-border bg-gradient-to-br from-primary/10 to-primary/5 p-6">
      <h2 className="text-xl font-bold">Receba conteúdo como este no seu e-mail</h2>
      <p className="mt-2 text-sm text-muted-foreground">
        Dicas semanais de gestão, marketing e IA para negócios de beleza e bem-estar. Sem spam,
        cancele quando quiser.
      </p>
      {done ? (
        <p className="mt-4 rounded-md bg-primary/10 px-4 py-3 text-sm font-medium text-foreground">
          Inscrição confirmada! Você receberá nossos próximos conteúdos.
        </p>
      ) : (
        <form onSubmit={onSubmit} className="mt-4 flex flex-col gap-2 sm:flex-row">
          <input
            type="email"
            required
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            placeholder="seu@email.com"
            className="h-10 flex-1 rounded-md border border-input bg-background px-3 text-sm outline-none focus:border-primary focus-visible:ring-2 focus-visible:ring-ring"
          />
          <Button type="submit" disabled={loading} className="h-10">
            {loading ? "Inscrevendo..." : "Quero receber"}
          </Button>
        </form>
      )}
    </section>
  );
}
