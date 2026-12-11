import type { LucideIcon } from "lucide-react";
import {
  Accessibility,
  Armchair,
  Baby,
  BatteryCharging,
  Beer,
  Coffee,
  Crown,
  Dog,
  ParkingSquare,
  Snowflake,
  Tv,
  Wifi,
} from "lucide-react";

/**
 * Extraído do arquivo do componente para satisfazer
 * `react-refresh/only-export-components`: um arquivo de componente que também
 * exporta função/constante derruba o Fast Refresh do módulo inteiro.
 */
export const AMENITY_DEFS: Array<{ key: string; label: string; icon: LucideIcon }> = [
  { key: "wifi", label: "Wi-Fi", icon: Wifi },
  { key: "parking", label: "Estacionamento", icon: ParkingSquare },
  { key: "accessibility", label: "Acessibilidade", icon: Accessibility },
  { key: "air_conditioning", label: "Ar-condicionado", icon: Snowflake },
  { key: "tv", label: "TV", icon: Tv },
  { key: "coffee", label: "Café", icon: Coffee },
  { key: "beer", label: "Cerveja", icon: Beer },
  { key: "vip_room", label: "Sala VIP", icon: Crown },
  { key: "kids_friendly", label: "Atende crianças", icon: Baby },
  { key: "pet_friendly", label: "Pet friendly", icon: Dog },
  { key: "waiting_area", label: "Área de espera", icon: Armchair },
  { key: "phone_charger", label: "Carregador", icon: BatteryCharging },
];

export type AmenitiesMap = Record<string, boolean>;
