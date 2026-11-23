// Helper puro para interpretar o retorno das RPCs de booking:
// - book_appointment_safe
// - book_appointment_admin
// - book_appointment_any_professional_admin
//
// Todas retornam SETOF de uma linha no formato:
//   { ok: boolean, appointment_id: string | null, error: string | null, professional_id?: string }
//
// Em caso de race condition / overlap, o Postgres pode disparar a constraint
// `appointments_no_overlap` antes da função formatar a linha — nesse caso
// `error.message` contém esse texto e devemos tratar como slot_taken.

export type BookRpcRow = {
  ok: boolean;
  appointment_id: string | null;
  error: string | null;
  professional_id?: string | null;
};

export type BookRpcOutcome =
  | { ok: true; appointmentId: string; professionalId: string | null }
  | {
      ok: false;
      error: "slot_taken" | "blocked" | "client_create_failed" | "book_failed";
      rawError: string | null;
    };

const KNOWN_ERRORS = new Set(["slot_taken", "blocked", "client_create_failed"]);

export function parseBookRpcResponse(
  data: unknown,
  pgError: { message?: string } | null | undefined,
): BookRpcOutcome {
  const row = Array.isArray(data)
    ? (data[0] as BookRpcRow | undefined)
    : (data as BookRpcRow | undefined);

  // Erro a nível do Postgres (constraint violation, deadlock etc.)
  if (pgError) {
    if (pgError.message?.includes("appointments_no_overlap")) {
      return { ok: false, error: "slot_taken", rawError: pgError.message };
    }
    return { ok: false, error: "book_failed", rawError: pgError.message ?? null };
  }

  if (!row) {
    return { ok: false, error: "book_failed", rawError: "empty_response" };
  }

  if (row.ok && row.appointment_id) {
    return {
      ok: true,
      appointmentId: row.appointment_id,
      professionalId: row.professional_id ?? null,
    };
  }

  const err = row.error ?? "book_failed";
  if (KNOWN_ERRORS.has(err)) {
    return {
      ok: false,
      error: err as "slot_taken" | "blocked" | "client_create_failed",
      rawError: row.error,
    };
  }
  return { ok: false, error: "book_failed", rawError: row.error };
}
