import type { Database } from "@/integrations/supabase/types";

export type Papel = Database["public"]["Enums"]["app_role"];

/** Lista fechada: os papéis que o banco aceita (tipo app_role). Faltar ou sobrar um não compila. */
const PAPEIS_DO_BANCO: Record<Papel, true> = {
  super_admin: true,
  owner: true,
  admin: true,
  manager: true,
  reception: true,
  customer: true,
  user: true,
};

export const PAPEIS = Object.keys(PAPEIS_DO_BANCO) as [Papel, ...Papel[]];
