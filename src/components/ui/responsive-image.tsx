/**
 * PR-049 — ResponsiveImage
 *
 * Renderiza <picture> com fontes AVIF → WebP → fallback (PNG/JPG),
 * aplicando defaults seguros: loading="lazy", decoding="async",
 * fetchPriority="low" e onError com handler centralizado (sem loop).
 *
 * Para imagens críticas acima da dobra (LCP), passe `priority`:
 * desativa lazy/low priority e aplica fetchpriority="high".
 */
import { forwardRef, useState, type ImgHTMLAttributes, type SyntheticEvent } from "react";

import { cn } from "@/lib/utils";
import { estiloDoAviso } from "@/lib/ui/aviso-de-imagem";
import { getPictureSources } from "@/lib/conteudo/picture-sources";

export type ResponsiveImageProps = Omit<
  ImgHTMLAttributes<HTMLImageElement>,
  "src" | "loading" | "decoding"
> & {
  /** URL final (já resolvida via getShopLogo/getBarberAvatar/etc). */
  src: string;
  alt: string;
  /** LCP candidate? Desativa lazy-loading e usa fetchpriority="high". */
  priority?: boolean;
  /** Handler de erro centralizado (handleShopLogoError, etc). */
  onError?: (event: SyntheticEvent<HTMLImageElement>) => void;
  /** Wrapper <picture> className. */
  pictureClassName?: string;
  /** Atributo nativo `sizes` propagado para os <source>. */
  sizes?: string;
};

export const ResponsiveImage = forwardRef<HTMLImageElement, ResponsiveImageProps>(
  function ResponsiveImage(
    {
      src,
      alt,
      priority = false,
      onError,
      pictureClassName,
      className,
      sizes,
      width,
      height,
      ...rest
    },
    ref,
  ) {
    const [error, setError] = useState(false);
    const sources = getPictureSources(src);
    const loading = priority ? "eager" : "lazy";
    const fetchPriority = priority ? "high" : "low";

    const handleLocalError = (e: SyntheticEvent<HTMLImageElement>) => {
      setError(true);
      if (onError) onError(e);
    };

    if (error) {
      return (
        <div
          className={cn(
            "flex items-center justify-center bg-muted/20 text-muted-foreground border border-dashed border-border rounded-lg",
            // a opacidade é da imagem (ex.: opacity-10 em contato.tsx); herdada pelo aviso, apagaria o texto
            className?.replace(/(^|\s)(?:[\w-]+:)*opacity-\d+(?=\s|$)/g, "$1"),
          )}
          style={estiloDoAviso(width, height)}
        >
          <div className="flex flex-col items-center gap-2 p-4 text-center">
            <div className="h-8 w-8 rounded-full bg-muted/30 flex items-center justify-center">
              <span className="text-xs">!</span>
            </div>
            <span className="text-xs font-bold">{alt || "Imagem indisponível"}</span>
          </div>
        </div>
      );
    }

    return (
      <picture className={cn(pictureClassName)}>
        {sources.avif ? <source type="image/avif" srcSet={sources.avif} sizes={sizes} /> : null}
        {sources.webp ? <source type="image/webp" srcSet={sources.webp} sizes={sizes} /> : null}
        <img
          ref={ref}
          src={sources.fallback}
          alt={alt}
          width={width}
          height={height}
          loading={loading}
          decoding="async"
          fetchPriority={fetchPriority}
          sizes={sizes}
          onError={handleLocalError}
          className={className}
          {...rest}
        />
      </picture>
    );
  },
);
