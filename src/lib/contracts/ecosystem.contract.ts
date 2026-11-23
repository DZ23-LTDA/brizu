import React from "react";
import { DZ23BarberLogo, DZ23BelezaLogo } from "@/components/ui/BrandIdentity";
export type DZ23Vertical = "barber" | "beauty";
export interface DZ23VerticalConfig {
  id: DZ23Vertical;
  name: string;
  logo: React.ComponentType<{ size?: number; className?: string }>;
  accentColor: string;
  bgColor: string;
  textColor: string;
  mutedTextColor: string;
  url: string;
}
export interface DZ23CrossSellConfig {
  source: DZ23Vertical;
  target: DZ23Vertical;
  targetUrl: string;
  title: string;
  description: string;
  ctaText: string;
}
export const DZ23_VERTICALS: Record<DZ23Vertical, DZ23VerticalConfig> = {
  barber: {
    id: "barber",
    name: "DZ23 Barber",
    logo: DZ23BarberLogo,
    accentColor: "#C9A227",
    bgColor: "#0B1220",
    textColor: "#FFFFFF",
    mutedTextColor: "#94A3B8",
    url: "https://dz23barber.com.br",
  },
  beauty: {
    id: "beauty",
    name: "DZ23 Beleza",
    logo: DZ23BelezaLogo,
    accentColor: "#6B2637",
    bgColor: "#FDFCFB",
    textColor: "#1A100F",
    mutedTextColor: "#71717A",
    url: "https://dz23beleza.com.br",
  },
};
export const BARBER_TO_BEAUTY: DZ23CrossSellConfig = {
  source: "barber",
  target: "beauty",
  targetUrl: "https://dz23beleza.com.br",
  title: "Tem um salão ou negócio de beleza?",
  description:
    "Conheça o DZ23 Beleza. Gestão, agenda, clientes e inteligência pensadas para salões, estética e profissionais da beleza.",
  ctaText: "Conhecer o DZ23 Beleza",
};
