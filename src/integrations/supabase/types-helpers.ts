export type { Database, Json } from "./types";
import type { Database, Json } from "./types";

/** JSON que pode ir para coluna jsonb NOT NULL (o banco recusa null). */
export type JsonNaoNulo = NonNullable<Json>;

/**
 * Valor JSON para coluna NOT NULL: `null` (JSON válido, que a validação de
 * entrada deixa passar) ou ausente viram o padrão. Antes um `null` chegava ao
 * banco e a gravação falhava em "violates not-null constraint".
 */
export function jsonOu(valor: Json | undefined, padrao: JsonNaoNulo): JsonNaoNulo {
  return valor ?? padrao;
}
import type { PostgrestResponse, PostgrestSingleResponse } from "@supabase/supabase-js";

export type Tables<T extends keyof Database["public"]["Tables"]> =
  Database["public"]["Tables"][T]["Row"];
export type Enums<T extends keyof Database["public"]["Enums"]> = Database["public"]["Enums"][T];

export type Professional = Tables<"professionals">;
export type Service = Tables<"services">;
export type Shop = Tables<"shops">;
export type Appointment = Tables<"appointments">;
export type Client = Tables<"clients">;
export type AppointmentStatus = Enums<"appointment_status">;
export type NoShowRule = Tables<"no_show_rules">;

export type DbResult<T> = T extends PromiseLike<infer U> ? U : never;
export type DbResultOk<T> = T extends PromiseLike<{ data: infer U }> ? Exclude<U, null> : never;
export type DbResultErr = {
  error: { message: string; details: string; hint: string; code: string };
};
