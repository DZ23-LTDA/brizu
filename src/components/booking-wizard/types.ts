import { Service, Professional, Shop } from "@/integrations/supabase/types-helpers";
import { Slot } from "@/lib/slots";

export type Step = 1 | 2 | 3 | 4 | 5 | 6;

export type BookingDraft = {
  shopId: string;
  shopSlug: string;
  serviceId: string | null;
  serviceName: string | null;
  professionalId: string | null;
  professionalName: string | null;
  date: string | null;
  time: string | null;
  duration: number | null;
  price: number | null;
};
