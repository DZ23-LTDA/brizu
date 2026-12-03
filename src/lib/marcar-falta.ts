import { toast } from "sonner";
import { logger } from "@/lib/logger";
import { resumoDoErro } from "@/lib/resumo-do-erro";

/*
 * Marcar falta, o MESMO caminho na Agenda e na Operação de Hoje (falha F18 da
 * especificação visual). Antes o "Hoje" só trocava o status e nunca registrava a falta
 * para cobrança: a falta marcada ali não gerava o evento cobrável.
 *
 * 1. grava o status `no_show` (setAppointmentStatusServer; repetir é idempotente);
 * 2. registra a falta para cobrança (recordNoShow), mandando SÓ o id do atendimento. O
 *    valor é calculado e gravado no servidor; a prévia mostrada na confirmação não entra
 *    aqui. Repetir é idempotente (índice único de uma falta por atendimento).
 *
 * Se o passo 2 falhar, a falta já está marcada: o aviso fica na tela com "Registrar de
 * novo" (em vez de sumir num toast), porque sem o registro a falta não é cobrável.
 */

type ResultadoDoStatus = { ok: true; idempotentHit?: boolean } | { ok: false; code: string };

export type PassosDaFalta = {
  gravarStatus: (args: {
    data: { shopId: string; appointmentId: string; status: "no_show" };
  }) => Promise<ResultadoDoStatus>;
  registrarFalta: (args: { data: { appointmentId: string } }) => Promise<unknown>;
};

export type ResultadoDaFalta =
  /** `valorGravado`: o que o SERVIDOR gravou (pode diferir da prévia se a política mudou). */
  | { tipo: "ok"; valorGravado?: number }
  | { tipo: "status_falhou" }
  | { tipo: "status_recusado"; code: string }
  | { tipo: "registro_falhou" }
  /** Recusa PERMANENTE: o atendimento não está mais em falta. Tentar de novo não adianta. */
  | { tipo: "registro_recusado" };

export const MENSAGEM_REGISTRO_RECUSADO =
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
  passos: PassosDaFalta,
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
  try {
    return { tipo: "ok", valorGravado: await registrar(passos, appointmentId) };
  } catch (e) {
    if (e instanceof RecusaPermanente) return { tipo: "registro_recusado" };
    logger.error("[falta] registro para cobrança falhou", resumoDoErro(e));
    return { tipo: "registro_falhou" };
  }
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

/** Aviso que FICA na tela até registrar: sem o registro, a falta não é cobrável. */
export function avisarRegistroDaFaltaFalhou(
  passos: Pick<PassosDaFalta, "registrarFalta">,
  appointmentId: string,
  depois?: () => void,
): void {
  const id = `falta-sem-registro-${appointmentId}`;
  toast.error("A falta foi marcada, mas o registro para cobrança falhou.", {
    id,
    duration: Number.POSITIVE_INFINITY,
    description: "Sem o registro, a falta não pode ser cobrada.",
    action: {
      label: "Registrar de novo",
      onClick: () => {
        void (async () => {
          try {
            await registrar(passos, appointmentId);
            toast.success("Falta registrada para cobrança.", { id });
          } catch (e) {
            if (e instanceof RecusaPermanente) {
              // nunca vai passar: troca o aviso infinito por um aviso que fecha sozinho
              toast.info(MENSAGEM_REGISTRO_RECUSADO, {
                id,
                duration: 8000,
                description: undefined,
                action: undefined,
              });
              depois?.();
              return;
            }
            logger.error("[falta] novo registro falhou", resumoDoErro(e));
            avisarRegistroDaFaltaFalhou(passos, appointmentId, depois);
          }
          depois?.();
        })();
      },
    },
  });
}
