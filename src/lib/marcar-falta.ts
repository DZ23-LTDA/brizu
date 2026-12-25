import { toast } from "sonner";
import { avisarComandaAberta } from "@/lib/financeiro/devolver-no-cancelamento";
import { logger } from "@/lib/infra/logger";
import { resumoDoErro } from "@/lib/infra/resumo-do-erro";

/*
 * Marcar falta, o MESMO caminho na Agenda e na Operação de Hoje (falha F18 da
 * especificação visual). Antes o "Hoje" só trocava o status e nunca registrava a falta
 * para cobrança: a falta marcada ali não gerava o evento cobrável.
 *
 * Grava o status `no_show` (setAppointmentStatusServer; repetir é idempotente) e só.
 * Desde a migração 20261124001920 o BANCO grava o evento de cobrança na mesma transação
 * e devolve o valor gravado (`falta`): falta e evento existem juntos ou nenhum dos dois.
 * O valor é decidido no banco; a prévia da confirmação não entra.
 *
 * Resposta `ok` SEM o evento é contrato quebrado: não é tratada como concluída e NÃO
 * dispara uma segunda gravação em outra transação (achado ALTO do Codex, rodada 5); a
 * tela avisa e recarrega a lista, que mostra o estado real (consistente pelo banco).
 * O recordNoShow continua para rever ou repetir faltas antigas (aviso de faltas sem
 * registro e "Registrar de novo").
 */

type ResultadoDoStatus =
  | {
      ok: true;
      idempotentHit?: boolean;
      comandaAberta?: boolean;
      falta?: { eventId: string; chargeAmount: number };
    }
  | { ok: false; code: string };

type PassosDaFalta = {
  gravarStatus: (args: {
    data: { shopId: string; appointmentId: string; status: "no_show" };
  }) => Promise<ResultadoDoStatus>;
  registrarFalta: (args: { data: { appointmentId: string } }) => Promise<unknown>;
};

type ResultadoDaFalta =
  /** `valorGravado`: o que o BANCO gravou (pode diferir da prévia se a política mudou). */
  | { tipo: "ok"; valorGravado?: number }
  | { tipo: "status_falhou" }
  | { tipo: "status_recusado"; code: string }
  /** `ok` sem o evento (contrato quebrado): não se sabe o que ficou; a tela recarrega. */
  | { tipo: "sem_confirmacao" };

/** A tela recarrega a lista, que mostra o estado real (o banco grava falta+evento juntos). */
export const MENSAGEM_FALTA_SEM_CONFIRMACAO =
  "Não foi possível confirmar o registro da falta. A lista foi recarregada: confira o atendimento.";

const MENSAGEM_REGISTRO_RECUSADO =
  "A falta não foi registrada para cobrança: o atendimento não está mais marcado como falta.";

/** Recusa que não passa com nova tentativa (o servidor disse por quê). */
class RecusaPermanente extends Error {}

/**
 * O servidor pode responder `{ ok: false }` em vez de lançar: isso também é falha.
 * `NAO_ESTA_EM_FALTA` é permanente; qualquer outra é tratada como passageira.
 */
async function registrar(
  passos: Pick<PassosDaFalta, "registrarFalta">,
  appointmentId: string,
): Promise<number | undefined> {
  const r = await passos.registrarFalta({ data: { appointmentId } });
  if (r && typeof r === "object" && (r as { ok?: unknown }).ok === false) {
    if ((r as { code?: unknown }).code === "NAO_ESTA_EM_FALTA") {
      throw new RecusaPermanente("atendimento não está em falta");
    }
    throw new Error("registro recusado pelo servidor");
  }
  // o valor que ESTÁ gravado (também quando a falta já estava registrada)
  const resposta = (r ?? {}) as { chargeAmount?: unknown };
  return typeof resposta.chargeAmount === "number" ? resposta.chargeAmount : undefined;
}

/**
 * Mensagem de sucesso com o valor que o SERVIDOR gravou: a prévia é só informativa e a
 * política/preço podem ter mudado entre a confirmação e o registro.
 */
export function mensagemDaFaltaRegistrada(valorGravado: number | undefined): string {
  if (valorGravado === undefined) return "Falta marcada e registrada para cobrança.";
  if (valorGravado <= 0) return "Falta marcada e registrada, sem cobrança.";
  const valor = valorGravado.toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
  return `Falta marcada e registrada para cobrança: ${valor}.`;
}

export async function marcarFalta(
  passos: Pick<PassosDaFalta, "gravarStatus">,
  shopId: string,
  appointmentId: string,
): Promise<ResultadoDaFalta> {
  let status: ResultadoDoStatus;
  try {
    status = await passos.gravarStatus({
      data: { shopId, appointmentId, status: "no_show" },
    });
  } catch (e) {
    // rede/servidor fora no passo 1: nada foi marcado; quem chamou avisa e a pessoa tenta de novo
    logger.error("[falta] gravar status falhou", resumoDoErro(e));
    return { tipo: "status_falhou" };
  }
  if (!status.ok) return { tipo: "status_recusado", code: status.code };
  avisarComandaAberta(status);
  // o banco gravou o evento junto com a falta: nada mais a fazer
  if (status.falta) return { tipo: "ok", valorGravado: status.falta.chargeAmount };
  logger.error("[falta] resposta sem o evento de cobrança (contrato)", { appointmentId });
  return { tipo: "sem_confirmacao" };
}

/**
 * Registrar uma falta que ficou sem registro (aviso persistente da Agenda e do Hoje).
 * Manda SÓ o id; o servidor exige o atendimento em `no_show` e é idempotente.
 * "recusado": o atendimento saiu de falta; a varredura seguinte já não o lista.
 */
export async function registrarFaltaPendente(
  passos: Pick<PassosDaFalta, "registrarFalta">,
  appointmentId: string,
): Promise<"ok" | "falhou" | "recusado"> {
  try {
    await registrar(passos, appointmentId);
    return "ok";
  } catch (e) {
    if (e instanceof RecusaPermanente) {
      toast.info(MENSAGEM_REGISTRO_RECUSADO);
      return "recusado";
    }
    logger.error("[falta] registro pendente falhou", resumoDoErro(e));
    toast.error("O registro para cobrança falhou de novo. O aviso continua na tela.");
    return "falhou";
  }
}
