import { DEFAULT_TZ } from "@/lib/datetime";
import { Link } from "@tanstack/react-router";
import { Calendar, Clock, Tag as TagIcon, AlertTriangle, FileText } from "lucide-react";

import { Card } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import { ResponsiveImage } from "@/components/ui/responsive-image";
import { getBlogCover, handleBlogCoverError } from "@/lib/default-images";
import type { BlogCardPost } from "@/lib/contracts/blog.contract";

export type { BlogCardPost };

function formatDate(value: string | null): string {
  if (!value) return "";
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return "";
  // O dia editorial deve coincidir no SSR e no navegador, independentemente do host.
  return d.toLocaleDateString("pt-BR", {
    day: "2-digit",
    month: "short",
    year: "numeric",
    timeZone: DEFAULT_TZ,
  });
}

/**
 * Card premium reutilizável do blog. Agnóstico de marca/vertical: o mesmo
 * componente serve DZ23 Barber e DZ23 Beleza.
 */
export function BlogPostCard({ post }: { post: BlogCardPost }) {
  const date = formatDate(post.published_at);

  return (
    <Link to="/blog/$slug" params={{ slug: post.slug }} className="group block">
      <Card className="h-full overflow-hidden border-border bg-surface transition hover:-translate-y-0.5 hover:shadow-md">
        <div className="aspect-[16/9] w-full overflow-hidden bg-muted">
          <ResponsiveImage
            src={getBlogCover(post.cover_image)}
            alt={post.title}
            width={1600}
            height={900}
            onError={handleBlogCoverError}
            className="h-full w-full object-cover transition group-hover:scale-105"
          />
        </div>
        <div className="p-5">
          {post.category ? (
            <Badge variant="secondary" className="mb-3 inline-flex items-center gap-1">
              <TagIcon className="h-3 w-3" />
              {post.category.name}
            </Badge>
          ) : null}
          <h2 className="text-lg font-bold leading-snug group-hover:text-gold-ink">{post.title}</h2>
          {post.excerpt ? (
            <p className="mt-2 line-clamp-3 text-sm text-muted-foreground">{post.excerpt}</p>
          ) : null}
          <div className="mt-4 flex flex-wrap items-center gap-3 text-xs text-muted-foreground">
            {date ? (
              <span className="inline-flex items-center gap-1">
                <Calendar className="h-3 w-3" />
                {date}
              </span>
            ) : null}
            {post.reading_time_minutes ? (
              <span className="inline-flex items-center gap-1">
                <Clock className="h-3 w-3" />
                {post.reading_time_minutes} min de leitura
              </span>
            ) : null}
            {post.author ? <span>por {post.author}</span> : null}
          </div>
        </div>
      </Card>
    </Link>
  );
}

/** Estado de carregamento com a mesma silhueta do card real. */
export function BlogPostCardSkeleton() {
  return (
    <Card className="overflow-hidden border-border bg-surface">
      <Skeleton className="aspect-[16/9] w-full rounded-none" />
      <div className="space-y-3 p-5">
        <Skeleton className="h-5 w-24 rounded-full" />
        <Skeleton className="h-6 w-4/5" />
        <Skeleton className="h-4 w-full" />
        <Skeleton className="h-4 w-2/3" />
      </div>
    </Card>
  );
}

export function BlogListSkeleton({ count = 4 }: { count?: number }) {
  return (
    <div className="grid gap-6 md:grid-cols-2">
      {Array.from({ length: count }).map((_, i) => (
        <BlogPostCardSkeleton key={i} />
      ))}
    </div>
  );
}

export function BlogEmptyState({
  message = "Fique atento às nossas atualizações. Novos conteúdos serão publicados em breve.",
}: {
  message?: string;
}) {
  return (
    <Card className="flex flex-col items-center gap-3 p-10 text-center">
      <FileText className="h-8 w-8 text-muted-foreground" aria-hidden="true" />
      <p className="text-sm text-muted-foreground">{message}</p>
    </Card>
  );
}

export function BlogErrorState({ onRetry }: { onRetry?: () => void }) {
  return (
    <Card className="flex flex-col items-center gap-3 p-10 text-center">
      <AlertTriangle className="h-8 w-8 text-destructive" aria-hidden="true" />
      <p className="text-sm text-muted-foreground">
        Não foi possível carregar os artigos agora. Tente novamente em instantes.
      </p>
      {onRetry ? (
        <button
          type="button"
          onClick={onRetry}
          className="text-sm font-semibold text-primary hover:underline"
        >
          Tentar novamente
        </button>
      ) : null}
    </Card>
  );
}
