import type { Json } from "@/integrations/supabase/types-helpers";
import {
  centralDaSofiaLigada,
  dispatchBarberEvolutionEventToSofiaCentral,
} from "@/lib/sofia/sofia-central-adapter.server";
import {
  avisarEquipeSemRegistro,
  reenviarConfirmacaoPendente,
} from "@/lib/sofia/sofia-confirmacao-pendente.server";
import { eventoDaCentral } from "@/lib/sofia/sofia-evento-da-central.server";
import {
  JANELA_DO_ENVIO_EM_ANDAMENTO_S,
  PULO_ENVIO_A_REVISAR,
  PULO_ENVIO_EM_ANDAMENTO,
  PULO_ENVIO_JA_REGISTRADO,
  PULO_FORA_DO_PRAZO,
  type ConferirPrazo,
  type ModoDoPrazo,
  type RegistrarAcao,
  type ReservarEnvio,
  type ResultadoDaReserva,
} from "@/lib/sofia/sofia-prazo";
import { idDaConfirmacao } from "@/lib/sofia/sofia-registro-do-envio.server";
import { logger } from "@/lib/infra/logger";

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
  /** R50: a ação na agenda já feita numa tentativa anterior; só falta confirmar */
  acao_feita_em: string | null;
  /**
   * R50 lote 4b: a linha chegou ao claim com a reserva sem dono de um item
   * antigo (enviando_desde sem envio_token, posta pela migração 2970): o envio do
   * código antigo pode estar no ar. Esta tentativa nunca reserva (a reserva não é
   * da vez dela) e nunca devolve a falha à fila (ver
   * FALHA_ENVIO_EM_ANDAMENTO).
   */
  reserva_sem_dono?: boolean;
};

type SofiaDispatchFailure = {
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
  /** R50: a ação na agenda foi feita; com o texto, guarda a confirmação a enviar */
  registrarAcao(id: string, lockToken: string, confirmacao?: string): Promise<boolean>;
  /** R50: sem confirmação guardada para reenviar, a conversa vai para a equipe */
  confirmacaoParaEquipe(id: string, lockToken: string): Promise<boolean>;
  /** R50: reserva o envio no item, logo antes do primeiro envio ao WhatsApp */
  reservarEnvio(id: string, lockToken: string, mensagemId: string): Promise<ResultadoDaReserva>;
  /** R50: o envio comprovadamente não saiu: solta a reserva desta tentativa */
  liberarEnvio(id: string, lockToken: string): Promise<boolean>;
}

/** R50: o que o item da fila oferece além do prazo (a ação feita e a equipe). */
export type SofiaDispatchFila = {
  registrarAcao: RegistrarAcao;
  paraEquipe: () => Promise<boolean>;
  reservarEnvio: ReservarEnvio;
};

const RESULTADOS_DA_RESERVA = new Set<ResultadoDaReserva>([
  "reservado",
  "ja_enviado",
  "em_andamento",
  "revisao",
  "sem_vez",
]);

type SofiaDispatch = (
  payload: Record<string, unknown>,
  item: SofiaDispatchOutboxItem,
  /** confere o prazo de 15 min no banco; chamar logo antes de agir */
  noPrazo: ConferirPrazo,
  fila?: SofiaDispatchFila,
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

/**
 * R50 lote 4a: o POST foi feito e o desfecho é incerto: a mensagem pode ter
 * saído. Vale "send_error", o "send_error:<motivo>" do áudio e o código da
 * fila com ele no fim ("SOFIA_CONFIRMACAO_REENVIO_FALHOU:send_error"). A
 * reserva fica: a próxima tentativa cai em "em andamento" e depois em revisão
 * (a equipe confere), nunca num reenvio automático. "envio_recusado"
 * (certamente não saiu) e as falhas de antes do POST soltam a reserva.
 */
const ENVIO_INCERTO = /^(?:[A-Z][A-Z0-9_]*:)?send_error(?::|$)/;
/**
 * R50 lote 4b: a central que respondeu 5xx ou 408, ou que não respondeu
 * (SOFIA_CENTRAL_ADAPTER_UNAVAILABLE: prazo, conexão caída), pode ter aceitado
 * o evento e mandado a resposta ao cliente. Configuração inválida e 4xx
 * (menos 408) não chegaram a ser aceitos. Os dois códigos valem sozinhos ou
 * com um sufixo depois de ":" (um motivo ou um detalhe que o adaptador
 * acrescente); outro código que só começa igual (…_UNAVAILABLE_X) não é este.
 * Uma recusa da central fora do formato <3 dígitos>[:<detalhe>] conta como
 * incerta: sem o status, não se prova que a central não aceitou.
 * SOFIA_CENTRAL_HTTP:<status> fica "certo" porque nenhum caminho do servidor o
 * produz: a central só responde pelo adaptador (SOFIA_CENTRAL_ADAPTER_*); é um
 * código fora do POST à central, e um 5xx dela chega como
 * SOFIA_CENTRAL_ADAPTER_REJECTED:5xx, que é incerto.
 */
const CENTRAL_SEM_RESPOSTA = /^SOFIA_CENTRAL_ADAPTER_UNAVAILABLE(?::|$)/;
const CENTRAL_RECUSOU = /^SOFIA_CENTRAL_ADAPTER_REJECTED(?::|$)/;
const STATUS_DA_RECUSA = /^SOFIA_CENTRAL_ADAPTER_REJECTED:(\d{3})(?::|$)/;
export function envioIncerto(falha: string): boolean {
  if (ENVIO_INCERTO.test(falha) || CENTRAL_SEM_RESPOSTA.test(falha)) return true;
  if (!CENTRAL_RECUSOU.test(falha)) return false;
  const recusa = STATUS_DA_RECUSA.exec(falha);
  if (!recusa) return true;
  const status = Number(recusa[1]);
  return status >= 500 || status === 408;
}

/**
 * Outra tentativa reservou o envio deste item e ele pode estar no ar. Esta
 * tentativa não toca na reserva nem devolve a falha à fila: o fail
 * (processing -> retry) derrubaria a reserva sem dono de um item antigo
 * (trg_sofia_reserva_sem_dono_cai, 2970), e a próxima tentativa reenviaria. A
 * linha fica com a vez desta tentativa; vencida a vez (5 min), o próximo claim
 * confere a reserva de novo: em andamento, ou revisão passada a janela
 * (JANELA_DO_ENVIO_EM_ANDAMENTO_S), nunca um reenvio. A reserva com dono também
 * fica: brizu_sofia_liberar_envio só solta a reserva da própria vez. O mesmo
 * vale para QUALQUER falha (exceção inclusive) numa linha que chegou com a
 * reserva sem dono: só o worker antigo pode devolvê-la à fila.
 */
const FALHA_ENVIO_EM_ANDAMENTO = "SOFIA_ENVIO_EM_ANDAMENTO";
const EM_ANDAMENTO = /(?:^|:)SOFIA_ENVIO_EM_ANDAMENTO(?::|$)/;
function seguraALinha(row: SofiaDispatchOutboxItem, falha: string): boolean {
  return row.reserva_sem_dono === true || EM_ANDAMENTO.test(falha);
}
/** Sem a fila não houve reserva desta tentativa: não há o que soltar. */
const FALHA_SEM_RESERVA = "SOFIA_CENTRAL_SEM_RESERVA";

const terminalLocalSkips = new Set([
  "ai_disabled",
  "ai_paused_shop",
  "human_requested",
  "ai_paused_conv",
  "human_assigned",
  "conv_closed",
  "last_not_inbound",
  "numero_bloqueado",
  // o item é de uma mensagem que já tem outra mais nova: o item dela responde
  "mensagem_superada",
  "mensagem_apagada",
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
          acao_feita_em: row.acao_feita_em ? String(row.acao_feita_em) : null,
          reserva_sem_dono: row.enviando_desde != null && row.envio_token == null,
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

    async registrarAcao(id, lockToken, confirmacao) {
      const { data, error } = await callRpc<boolean>(admin, "brizu_sofia_registrar_acao", {
        p_id: id,
        p_lock_token: lockToken,
        p_confirmacao: confirmacao ?? null,
      });
      if (error) throw new Error(error.message);
      return data === true;
    },

    async reservarEnvio(id, lockToken, mensagemId) {
      const { data, error } = await callRpc<string>(admin, "brizu_sofia_reservar_envio", {
        p_id: id,
        p_lock_token: lockToken,
        p_mensagem_id: mensagemId,
        p_em_andamento_s: JANELA_DO_ENVIO_EM_ANDAMENTO_S,
      });
      if (error) throw new Error(error.message);
      if (!RESULTADOS_DA_RESERVA.has(data as ResultadoDaReserva)) {
        throw new Error("sofia_outbox_reserva_invalida");
      }
      return data as ResultadoDaReserva;
    },

    async liberarEnvio(id, lockToken) {
      const { data, error } = await callRpc<boolean>(admin, "brizu_sofia_liberar_envio", {
        p_id: id,
        p_lock_token: lockToken,
      });
      if (error) throw new Error(error.message);
      return data === true;
    },

    async confirmacaoParaEquipe(id, lockToken) {
      const { data, error } = await callRpc<boolean>(admin, "brizu_sofia_confirmacao_para_equipe", {
        p_id: id,
        p_lock_token: lockToken,
      });
      if (error) throw new Error(error.message);
      return data === true;
    },
  };
}

export const dispatchBarberSofiaOutboxItem: SofiaDispatch = async (
  payload,
  item,
  noPrazo,
  fila,
) => {
  // a ação na agenda já foi feita numa tentativa anterior: só reenvia a
  // confirmação guardada (sem o modelo, sem agir de novo, sem a central)
  // (sem a fila, sem ida à equipe: a linha sem texto espera a vez vencer e o
  // próximo claim, que passa a fila)
  if (item.acao_feita_em) {
    return reenviarConfirmacaoPendente(
      payload,
      item,
      noPrazo,
      fila?.paraEquipe ?? (async () => false),
      fila?.reservarEnvio,
    );
  }
  // a central responde ela mesma: o prazo é conferido antes de entregar a ela
  if (!(await noPrazo())) return { mode: "expired" };
  // R50 lote 4b: a central manda a resposta ao cliente ela mesma, então a
  // reserva do envio cerca o POST para ela: a entrega incerta (prazo, 5xx)
  // prende a reserva e a próxima tentativa vai para revisão, em vez de
  // entregar o evento de novo (a chave x-idempotency-key é estável, mas não
  // há como provar daqui que a central a respeita). Sem a fila, sem reserva:
  // nada vai à central (falha fechada)
  let eventoParaACentral = payload;
  if (centralDaSofiaLigada()) {
    // a fila guarda só ids: o evento é remontado antes da reserva (se falhar, nada fica preso)
    const evento = await eventoDaCentral(item, payload);
    if (!evento) return { mode: "failed", code: "SOFIA_CENTRAL_SEM_MENSAGEM" };
    if (evento === "numero_bloqueado") return { mode: "accepted", statusCode: 204 };
    eventoParaACentral = evento;
    if (!fila?.reservarEnvio) return { mode: "failed", code: FALHA_SEM_RESERVA };
    const reserva = await fila.reservarEnvio();
    if (reserva === "ja_enviado") return { mode: "accepted", statusCode: 208 };
    if (reserva === "em_andamento") return { mode: "failed", code: FALHA_ENVIO_EM_ANDAMENTO };
    if (reserva !== "reservado") return { mode: "expired" };
  }
  const central = await dispatchBarberEvolutionEventToSofiaCentral(
    eventoParaACentral,
    fetch,
    `sofia-outbox:${item.id}`,
  );
  if (central.mode !== "disabled") return central;

  const { sofiaBarberReply } = await import("@/lib/sofia/sofia-barber.server");
  // o registro da ação que falhou (erro no banco, ou recusado porque a vez
  // venceu durante a ação) e não foi refeito depois: sem ele, uma confirmação
  // que também não sair morreria por idade calada
  let registroFalhou = false;
  const registrarAcao: RegistrarAcao | undefined = fila
    ? async (confirmacao) => {
        try {
          const ok = await fila.registrarAcao(confirmacao);
          registroFalhou = !ok;
          return ok;
        } catch (e) {
          registroFalhou = true;
          throw e;
        }
      }
    : undefined;
  // a mensagem deste item: a Sofia reserva em nome dela (marcador por mensagem)
  const local = await sofiaBarberReply(
    item.shop_id,
    item.conversation_id,
    item.message_id,
    noPrazo,
    registrarAcao,
    idDaConfirmacao(item.id),
    fila?.reservarEnvio,
  );
  if (local.ok) return { mode: "accepted", statusCode: 200 };
  // a reserva não deixou enviar: a resposta deste item já está gravada (a
  // linha completa), a linha já morreu para revisão (nada a completar nem a
  // falhar), ou outra tentativa reservou há pouco (a fila tenta depois)
  if (local.skipped === PULO_ENVIO_JA_REGISTRADO) return { mode: "accepted", statusCode: 208 };
  if (local.skipped === PULO_ENVIO_A_REVISAR) return { mode: "expired" };
  if (local.skipped === PULO_ENVIO_EM_ANDAMENTO) {
    return { mode: "failed", code: FALHA_ENVIO_EM_ANDAMENTO };
  }
  // a ação foi feita sem registro e a confirmação não saiu: a equipe avisa o
  // cliente (sem a marca, a nova tentativa morreria por idade sem aviso)
  const equipeAvisada = registroFalhou && (await avisarEquipeSemRegistro(item));
  if (local.skipped === PULO_FORA_DO_PRAZO) return { mode: "expired" };
  if (equipeAvisada) return { mode: "accepted", statusCode: 204 };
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
      const result = await dispatch(
        payloadObject(row.payload),
        row,
        (modo) => store.noPrazo(row.id, row.lock_token, modo),
        {
          registrarAcao: (confirmacao) => store.registrarAcao(row.id, row.lock_token, confirmacao),
          paraEquipe: () => store.confirmacaoParaEquipe(row.id, row.lock_token),
          reservarEnvio: () => store.reservarEnvio(row.id, row.lock_token, idDaConfirmacao(row.id)),
        },
      );
      // fora do prazo: brizu_sofia_resposta_no_prazo já matou a linha por idade
      // (ou ela é de outra tentativa, ou foi para a equipe sem confirmação a
      // reenviar); completar ou falhar perderia a vez
      if (result.mode === "expired") {
        stats.dead++;
        continue;
      }
      failure = dispatchFailureReason(result);
      // a resposta voltou com falha e o envio certamente não saiu (o provedor
      // recusou, ou nem chegou a enviar): solta a reserva desta tentativa, para
      // a próxima enviar. Envio incerto (send_error) e exceção (abaixo) não
      // soltam: não se sabe se saiu, e a próxima tentativa cai em "em
      // andamento" e depois em revisão. Erro ao soltar fica no log: a reserva
      // presa leva à revisão, nunca ao reenvio.
      if (
        failure &&
        !seguraALinha(row, failure) &&
        failure !== FALHA_SEM_RESERVA &&
        !envioIncerto(failure)
      ) {
        try {
          await store.liberarEnvio(row.id, row.lock_token);
        } catch (e) {
          logger.warn("[sofia-outbox] não soltou a reserva do envio", {
            item_id: row.id,
            erro: e instanceof Error ? e.message : String(e),
          });
        }
      }
    } catch (error) {
      failure = error instanceof Error ? error.message : "SOFIA_DISPATCH_CRASH";
    }

    // outra tentativa está com o envio no ar, ou a linha veio com a reserva sem
    // dono: não solta nem devolve a falha (ver FALHA_ENVIO_EM_ANDAMENTO); a
    // linha espera a vez vencer
    if (failure && seguraALinha(row, failure)) {
      stats.retry++;
      continue;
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
