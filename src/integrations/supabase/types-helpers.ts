export type { Database, Json } from "./types";
import type { Database, Json } from "./types";

/** JSON que pode ir para coluna jsonb NOT NULL (o banco recusa null). */
type JsonNaoNulo = NonNullable<Json>;

/**
 * Valor JSON para coluna NOT NULL: `null` (JSON válido, que a validação de
 * entrada deixa passar) ou ausente viram o padrão. Antes um `null` chegava ao
 * banco e a gravação falhava em "violates not-null constraint".
 */
export function jsonOu(valor: Json | undefined, padrao: JsonNaoNulo): JsonNaoNulo {
  return valor ?? padrao;
}

export type Tables<T extends keyof Database["public"]["Tables"]> =
  Database["public"]["Tables"][T]["Row"];
export type Enums<T extends keyof Database["public"]["Enums"]> = Database["public"]["Enums"][T];

export type Professional = Tables<"professionals">;
export type Service = Tables<"services">;
/** Dado interno do estabelecimento: só o servidor lê (20261124003595). */
type ColunaFechadaDoEstabelecimento =
  | "cnpj"
  | "legal_name"
  | "email"
  | "mp_preapproval_id"
  | "plan_origem"
  | "plan_estado_versao"
  | "excesso_avisado_em"
  | "suspensa_em"
  | "oculta_em"
  | "needs_owner_review"
  | "import_id"
  | "source"
  | "source_platform"
  | "source_url"
  | "claim_status"
  | "claimed_at"
  | "whatsapp_instance";
/** O estabelecimento como a sessão da pessoa o lê. */
export type Shop = Omit<Tables<"shops">, ColunaFechadaDoEstabelecimento>;
export type Appointment = Tables<"appointments">;
export type Client = Tables<"clients">;
export type AppointmentStatus = Enums<"appointment_status">;
