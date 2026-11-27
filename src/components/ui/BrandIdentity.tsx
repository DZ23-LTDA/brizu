import React from "react";
import { cn } from "@/lib/utils";

interface LogoProps extends React.HTMLAttributes<HTMLDivElement> {
  variant?: "monochrome" | "beauty";
  size?: number;
}

/** Símbolo oficial do Brizu (o "b" com detalhe coral), igual ao do protótipo aprovado. */
export const BrizuLogo = ({ size = 32, className, ...props }: LogoProps) => (
  <div
    className={cn("relative shrink-0 overflow-hidden rounded-[24%]", className)}
    style={{ width: size, height: size }}
    {...props}
  >
    <img
      src="/brand/brizu-icon.svg"
      alt=""
      aria-hidden="true"
      className="h-full w-full object-contain"
    />
  </div>
);

/** Nome "Brizu" (sem assinatura de empresa: decisão do dono em 2026-11-23). */
export const BrizuWordmark = ({
  className,
  size = "md",
  tone = "dark",
}: {
  className?: string;
  size?: "sm" | "md" | "lg";
  tone?: "dark" | "light";
}) => (
  <div className={cn("flex items-baseline gap-2", className)}>
    <span
      className={cn(
        "font-display font-bold tracking-[-0.04em]",
        tone === "dark" ? "text-white" : "text-foreground",
        size === "sm" ? "text-lg" : size === "md" ? "text-2xl" : "text-3xl md:text-4xl",
      )}
    >
      Brizu
    </span>
  </div>
);

/** DZ23 Beleza identity — sister vertical, intentionally distinct. */
export const DZ23BelezaLogo = ({ size = 32, className, ...props }: LogoProps) => (
  <div
    className={cn("relative shrink-0 overflow-hidden rounded-[24%]", className)}
    style={{ width: size, height: size }}
    {...props}
  >
    <img
      src="/brand/dz23-beleza-logo.webp"
      alt=""
      aria-hidden="true"
      className="h-full w-full object-contain"
    />
  </div>
);

export const DZ23BelezaWordmark = ({
  className,
  size = "md",
}: {
  className?: string;
  size?: "sm" | "md" | "lg";
}) => (
  <div className={cn("flex items-baseline gap-2", className)}>
    <span
      className={cn(
        "font-display font-bold tracking-[-0.04em] text-marca-tinta",
        size === "sm" ? "text-lg" : size === "md" ? "text-2xl" : "text-3xl md:text-4xl",
      )}
    >
      DZ23
    </span>
    <span
      className={cn(
        "font-sans font-medium tracking-[-0.02em] text-marca-vinho",
        size === "sm" ? "text-base" : size === "md" ? "text-xl" : "text-2xl",
      )}
    >
      Beleza
    </span>
  </div>
);
