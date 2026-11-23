import React from "react";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { ArrowRight } from "lucide-react";
import { DZ23_VERTICALS, type DZ23CrossSellConfig } from "@/lib/contracts/ecosystem.contract";
import {
  DZ23BarberWordmark,
  DZ23BarberLogo,
  DZ23BelezaWordmark,
} from "@/components/ui/BrandIdentity";
const beautyHeroAsset = { url: "/marketing/beauty-cross-sell-720.webp" };
interface Props {
  config: DZ23CrossSellConfig;
  className?: string;
}
export interface CrossSellEvent {
  name: "cross_sell_click";
  sourceVertical: string;
  targetVertical: string;
  placement: "public_cross_sell";
}
export const DZ23VerticalCrossSell = ({ config, className }: Props) => {
  const target = DZ23_VERTICALS[config.target];
  if (!target) return null;
  const handleAnalytics = () => {
    const event: CrossSellEvent = {
      name: "cross_sell_click",
      sourceVertical: config.source,
      targetVertical: config.target,
      placement: "public_cross_sell",
    };
    void event;
  };
  return (
    <section
      className={cn("relative overflow-hidden px-6 py-20 md:px-12 md:py-24", className)}
      style={{ backgroundColor: target.bgColor }}
    >
      <div
        className="pointer-events-none absolute inset-0 opacity-[0.035] bg-[radial-gradient(circle_at_20%_30%,currentColor_1px,transparent_1px)] bg-[length:32px_32px]"
        style={{ color: target.accentColor }}
      />
      <div className="relative z-10 mx-auto max-w-7xl">
        <div className="flex flex-col items-center justify-between gap-12 md:flex-row lg:gap-20">
          <div className="flex-1 space-y-8 text-center md:text-left">
            {target.id === "barber" ? (
              <div className="inline-flex items-center gap-4">
                <DZ23BarberLogo size={64} />
                <DZ23BarberWordmark size="lg" />
              </div>
            ) : (
              <div className="inline-flex items-center gap-4">
                <target.logo size={56} />
                <DZ23BelezaWordmark size="lg" />
              </div>
            )}
            <div className="space-y-4">
              <h2
                className="font-display text-4xl font-bold leading-[1.05] tracking-[-0.04em] md:text-5xl lg:text-6xl"
                style={{ color: target.textColor }}
              >
                {config.title}
              </h2>
              <p
                className="mx-auto max-w-xl font-sans text-lg font-medium leading-relaxed md:mx-0 md:text-xl"
                style={{ color: target.mutedTextColor }}
              >
                {config.description}
              </p>
            </div>
            <div className="pt-4">
              <Button
                asChild
                size="lg"
                className="h-14 border-none px-10 text-[10px] font-bold uppercase tracking-[0.2em] transition-transform hover:scale-[1.02] active:scale-[0.98]"
                style={{ backgroundColor: target.accentColor, color: "#FDFCFB" }}
                onClick={handleAnalytics}
              >
                <a
                  href={config.targetUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  aria-label={`Conhecer a plataforma ${target.name}`}
                >
                  {config.ctaText}
                  <ArrowRight className="ml-3 h-4 w-4" />
                </a>
              </Button>
            </div>
          </div>
          <div className="w-full flex-1">
            <div className="group relative aspect-video overflow-hidden rounded-2xl border border-black/5 shadow-2xl lg:aspect-[4/3]">
              <img
                src={beautyHeroAsset.url}
                alt="Ambiente premium de salão de beleza"
                width={720}
                height={540}
                loading="lazy"
                decoding="async"
                className="h-full w-full object-cover transition-transform duration-700 group-hover:scale-105"
              />
              <div className="absolute inset-0 bg-[#1A100F]/10 transition-colors group-hover:bg-[#1A100F]/5" />
            </div>
          </div>
        </div>
      </div>
    </section>
  );
};
