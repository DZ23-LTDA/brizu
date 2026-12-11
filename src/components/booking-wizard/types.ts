import { Service, Professional, Shop } from "@/integrations/supabase/types-helpers";
import { Slot } from "@/lib/slots";

export type Step = 1 | 2 | 3 | 4 | 5 | 6;

export type BookingDraft = {
  /** Último envio feito com este rascunho (TEC-23). */
  envio?: string;
  shopId: string;
  shopSlug: string;
  serviceId: string | null;
  serviceName: string | null;
  professionalId: string | null;
  professionalName: string | null;
  /**
   * A pessoa escolheu "sem preferência" de profissional. Escolher o horário fixa
   * um profissional em `professionalId`; isto guarda a escolha original, para um
   * horário ocupado voltar mostrando os horários de todos (F16). Opcional:
   * rascunhos antigos não têm o campo.
   */
  semPreferencia?: boolean;
  date: string | null;
  time: string | null;
  duration: number | null;
  price: number | null;
};
