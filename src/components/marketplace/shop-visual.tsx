import { useState } from "react";
import { cn } from "@/lib/utils";

/**
 * Imagem de um estabelecimento, com fallback de monograma.
 *
 * ORIGEM COMPARTILHADA com `dz23barber` e `dz23-beleza`. Nada confere que os
 * repositórios sigam iguais. Este arquivo mudou aqui depois da origem (último
 * ajuste, pelo histórico do git: 2026-11-25): não presuma igualdade; ao copiar
 * para lá, compare antes.
 *
 * Não usamos foto genérica de banco de imagens como placeholder. Uma foto de
 * salão que não é o salão daquele lojista mente para o cliente que está
 * escolhendo onde ir. O fallback é a inicial do nome sobre a cor da própria
 * marca do estabelecimento (`shops.primary_color`), que é dado real dele.
 */
export function ShopVisual({
  name,
  src,
  primaryColor,
  className,
  rounded = "rounded-xl",
  priority = false,
}: {
  name: string;
  src: string | null | undefined;
  primaryColor?: string | null;
  className?: string;
  rounded?: string;
  priority?: boolean;
}) {
  const [failed, setFailed] = useState(false);
  const showImage = !!src && !failed;

  const initials = name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w.charAt(0).toUpperCase())
    .join("");

  if (showImage) {
    return (
      <img
        src={src}
        alt={name}
        width={640}
        height={400}
        loading={priority ? "eager" : "lazy"}
        decoding="async"
        onError={() => setFailed(true)}
        className={cn("h-full w-full object-cover", rounded, className)}
      />
    );
  }

  return (
    <div
      aria-hidden="true"
      className={cn(
        "flex h-full w-full items-center justify-center bg-muted font-display font-black tracking-tight",
        primaryColor ? "text-white/90" : "text-muted-foreground",
        rounded,
        className,
      )}
      style={{
        background: primaryColor
          ? `linear-gradient(135deg, ${primaryColor} 0%, ${primaryColor}cc 100%)`
          : undefined,
      }}
    >
      <span>{initials || "?"}</span>
    </div>
  );
}
