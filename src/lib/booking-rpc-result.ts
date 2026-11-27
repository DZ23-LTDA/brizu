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
      /** Sem resposta da RPC (erro do Postgres/rede, resposta vazia): falha
       * temporária, não recusa do pedido. */
      temporario?: true;
    };

const KNOWN_ERRORS = new Set(["slot_taken", "blocked", "client_create_failed"]);

/**
 * Erro do banco que pode passar sozinho (reenviar resolve): sem código (rede,
 * cancelamento, tempo esgotado do cliente), conexão (08), concorrência (40:
 * serialização, deadlock), recursos (53), operador/tempo (57: statement
 * timeout, shutdown), trava indisponível (55P03) e falha de sistema (58).
 * Dado inválido (22), integridade (23), permissão (42501), exceção de
 * validação (P0001) etc. são definitivos.
 */
export function erroTransitorio(code: string | null | undefined): boolean {
  if (!code) return true;
  return /^(08|40|53|57|58)/.test(code) || code === "55P03";
}

export function parseBookRpcResponse(
  data: unknown,
  pgError: { message?: string; code?: string } | null | undefined,
): BookRpcOutcome {
  const row = Array.isArray(data)
    ? (data[0] as BookRpcRow | undefined)
    : (data as BookRpcRow | undefined);

  // Erro a nível do Postgres (constraint violation, deadlock etc.)
  if (pgError) {
    if (pgError.message?.includes("appointments_no_overlap")) {
      return { ok: false, error: "slot_taken", rawError: pgError.message };
    }
    return {
      ok: false,
      error: "book_failed",
      rawError: pgError.message ?? null,
      ...(erroTransitorio(pgError.code) ? { temporario: true as const } : {}),
    };
  }

  if (!row) {
    return { ok: false, error: "book_failed", rawError: "empty_response", temporario: true };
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
