import type { Json } from "@/integrations/supabase/types-helpers";
import { dispatchBarberEvolutionEventToSofiaCentral } from "@/lib/sofia/sofia-central-adapter.server";
import { PULO_FORA_DO_PRAZO, type ConferirPrazo, type ModoDoPrazo } from "@/lib/sofia/sofia-prazo";

type SupabaseAdmin = typeof import("@/integrations/supabase/client.server").supabaseAdmin;
type RpcError = { message: string; code?: string };
type UntypedRpc = (
  name: string,
  params: Record<string, unknown>,
) => Promise<{ data: unknown; error: RpcError | null }>;

export type SofiaDispatchOutboxItem = {
  id: string;
  shop_id: string;
  conversation_id: string;
  message_id: string;
  idempotency_key: string;
  payload: Json;
  attempts: number;
  max_attempts: number;
  lock_token: string;
};

export type SofiaDispatchFailure = {
  status: "retry" | "dead";
  nextAttemptAt: string | null;
};

export interface SofiaDispatchOutboxStore {
  claim(batchSize: number): Promise<SofiaDispatchOutboxItem[]>;
  complete(id: string, lockToken: string): Promise<void>;
  fail(id: string, lockToken: string, error: string): Promise<SofiaDispatchFailure>;
  /**
   * R50: no prazo de 15 min do recebimento (conforme o modo) e com a vez desta
   * tentativa, viva? false = não age (a linha morreu por idade, ou a vez venceu
   * ou é de outra tentativa).
   */
  noPrazo(id: string, lockToken: string, modo?: ModoDoPrazo): Promise<boolean>;
}

export type SofiaDispatch = (
  payload: Record<string, unknown>,
  item: SofiaDispatchOutboxItem,
  /** confere o prazo de 15 min no banco; chamar logo antes de agir */
  noPrazo: ConferirPrazo,
) => Promise<
  | { mode: "accepted"; statusCode: number }
  | { mode: "disabled" }
  | { mode: "failed"; code: string; statusCode?: number }
  // fora do prazo: a linha já está morta por idade (ou é de outra tentativa)
  | { mode: "expired" }
>;

function payloadObject(payload: Json): Record<string, unknown> {
  if (!payload || Array.isArray(payload) || typeof payload !== "object") {
    throw new Error("sofia_outbox_payload_invalid");
  }
  return payload as Record<string, unknown>;
}

function dispatchFailureReason(
  result: Exclude<Awaited<ReturnType<SofiaDispatch>>, { mode: "expired" }>,
): string | null {
  if (result.mode === "accepted") return null;
  if (result.mode === "disabled") return "SOFIA_DISPATCH_DISABLED";
  return `${result.code}${typeof result.statusCode === "number" ? `:${result.statusCode}` : ""}`;
}

const terminalLocalSkips = new Set([
  "ai_disabled",
  "ai_paused_shop",
  "human_requested",
  "ai_paused_conv",
  "human_assigned",
  "conv_closed",
  "last_not_inbound",
  // o item é de uma mensagem que já tem outra mais nova: o item dela responde
  "mensagem_superada",
  // loja sem agendamento: a frase neutra já saiu (ou outro item a envia), ou a
  // conversa foi reservada para a equipe sem conseguir registrar a frase
  "loja_sem_agendamento_ja_avisada",
  "loja_sem_agendamento_sem_registro",
]);

async function callRpc<T>(
  admin: SupabaseAdmin,
  name: string,
  params: Record<string, unknown>,
): Promise<{ data: T | null; error: RpcError | null }> {
  const rpc = admin.rpc as unknown as UntypedRpc;
  return (await rpc.call(admin, name, params)) as { data: T | null; error: RpcError | null };
}

export function createSupabaseSofiaDispatchOutboxStore(
  admin: SupabaseAdmin,
): SofiaDispatchOutboxStore {
  return {
    async claim(batchSize) {
      const { data, error } = await callRpc<Array<Record<string, unknown>>>(
        admin,
        "claim_sofia_dispatch_outbox",
        { p_batch_size: batchSize },
      );
      if (error) throw new Error(error.message);
      return (data ?? []).map((row) => {
        if (!row.lock_token) throw new Error("sofia_outbox_claim_missing_lock_token");
        return {
          id: String(row.id),
          shop_id: String(row.shop_id),
          conversation_id: String(row.conversation_id),
          message_id: String(row.message_id),
          idempotency_key: String(row.idempotency_key),
          payload: row.payload as Json,
          attempts: Number(row.attempts),
          max_attempts: Number(row.max_attempts),
          lock_token: String(row.lock_token),
        };
      });
    },

    async complete(id, lockToken) {
      const { data, error } = await callRpc<boolean>(admin, "complete_sofia_dispatch_outbox", {
        p_id: id,
        p_lock_token: lockToken,
      });
      if (error) throw new Error(error.message);
      if (data !== true) throw new Error("sofia_outbox_completion_lost_lease");
    },

    async fail(id, lockToken, failure) {
      const { data, error } = await callRpc<
        Array<{ status: "retry" | "dead"; next_attempt_at: string | null }>
      >(admin, "fail_sofia_dispatch_outbox", {
        p_id: id,
        p_lock_token: lockToken,
        p_error: failure,
      });
      if (error) throw new Error(error.message);
      const result = data?.[0];
      if (!result || (result.status !== "retry" && result.status !== "dead")) {
        throw new Error("sofia_outbox_failure_lost_lease");
      }
      return { status: result.status, nextAttemptAt: result.next_attempt_at };
    },

    async noPrazo(id, lockToken, modo = "agir") {
      const { data, error } = await callRpc<boolean>(admin, "brizu_sofia_resposta_no_prazo", {
        p_id: id,
        p_lock_token: lockToken,
        p_modo: modo,
      });
      if (error) throw new Error(error.message);
      return data === true;
    },
  };
}

export const dispatchBarberSofiaOutboxItem: SofiaDispatch = async (payload, item, noPrazo) => {
  // a central responde ela mesma: o prazo é conferido antes de entregar a ela
  if (!(await noPrazo())) return { mode: "expired" };
  const central = await dispatchBarberEvolutionEventToSofiaCentral(
    payload,
    fetch,
    `sofia-outbox:${item.id}`,
  );
  if (central.mode !== "disabled") return central;

  const { sofiaBarberReply } = await import("@/lib/sofia/sofia-barber.server");
  // a mensagem deste item: a Sofia reserva em nome dela (marcador por mensagem)
  const local = await sofiaBarberReply(
    item.shop_id,
    item.conversation_id,
    item.message_id,
    noPrazo,
  );
  if (local.ok) return { mode: "accepted", statusCode: 200 };
  if (local.skipped === PULO_FORA_DO_PRAZO) return { mode: "expired" };
  if (local.skipped && terminalLocalSkips.has(local.skipped)) {
    return { mode: "accepted", statusCode: 204 };
  }
  return { mode: "failed", code: local.error ?? local.skipped ?? "SOFIA_LOCAL_FAILED" };
};

export async function processSofiaDispatchOutbox(
  store: SofiaDispatchOutboxStore,
  dispatch: SofiaDispatch = dispatchBarberSofiaOutboxItem,
  batchSize = 20,
) {
  const rows = await store.claim(Math.max(1, Math.min(batchSize, 100)));
  const stats = { claimed: rows.length, succeeded: 0, retry: 0, dead: 0 };

  for (const row of rows) {
    let failure: string | null;
    try {
      const result = await dispatch(payloadObject(row.payload), row, (modo) =>
        store.noPrazo(row.id, row.lock_token, modo),
      );
      // fora do prazo: brizu_sofia_resposta_no_prazo já matou a linha por idade
      // (ou ela é de outra tentativa); completar ou falhar perderia a vez
      if (result.mode === "expired") {
        stats.dead++;
        continue;
      }
      failure = dispatchFailureReason(result);
    } catch (error) {
      failure = error instanceof Error ? error.message : "SOFIA_DISPATCH_CRASH";
    }

    if (!failure) {
      await store.complete(row.id, row.lock_token);
      stats.succeeded++;
      continue;
    }

    const outcome = await store.fail(row.id, row.lock_token, failure);
    stats[outcome.status]++;
  }

  return stats;
}
