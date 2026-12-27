import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { lerBytesAte } from "@/lib/infra/corpo-limitado";
import { idFixo } from "@/lib/infra/id-fixo.server";
import { logger } from "@/lib/infra/logger";
import { diaNaLoja, FUSO_PLATAFORMA } from "@/lib/shop-clock";

/** kind do aviso em platform_notifications, só da super administração (sem estabelecimento de origem). */
const AVISO_MODELO_INDISPONIVEL = "ia.modelo_indisponivel";
const PRAZO_DO_AVISO_MS = 5_000;
const TETO_DO_CORPO_BYTES = 16 * 1024;

const CODIGO_DE_MODELO =
  /model_not_found|model_decommissioned|model_deprecated|model not exist|model[^.{}]{0,120}(?:does not exist|no longer available|has been (?:shut down|deprecated|decommissioned))/i;

/**
 * O provedor recusou o MODELO, e não o pedido. O 404 não diz o motivo: modelo desligado, nome errado, chave sem acesso a
 * ele ou endereço errado. Nos quatro casos este provedor não vai responder, e vale tentar o próximo.
 */
export function modeloIndisponivel(status: number | undefined, corpo = ""): boolean {
  if (status === 404 || status === 410) return true;
  return (status === 400 || status === 403) && CODIGO_DE_MODELO.test(corpo);
}

const avisados = new Set<string>();

/**
 * Se a recusa foi do modelo, avisa a super administração, uma vez por dia e por modelo, e devolve true.
 * O corpo só serve para reconhecer o erro: ele pode repetir a conversa e não vai para o aviso nem para o log.
 */
export async function avisarSeModeloSumiu(
  provedor: string,
  modelo: string,
  status: number | undefined,
  corpo?: string,
): Promise<boolean> {
  if (!modeloIndisponivel(status, corpo)) return false;
  const id = idFixo(
    `${AVISO_MODELO_INDISPONIVEL}:${provedor}:${modelo}:${diaNaLoja(new Date(), FUSO_PLATAFORMA)}`,
  );
  if (avisados.has(id)) return true;
  avisados.add(id);
  logger.error("[ia] provedor recusou o modelo", undefined, { provedor, modelo, status });
  try {
    const { error } = await supabaseAdmin
      .from("platform_notifications")
      .upsert(
        {
          id,
          kind: AVISO_MODELO_INDISPONIVEL,
          severity: "critical",
          title: "Provedor de IA recusou o modelo",
          message: `O provedor ${provedor} recusou o modelo ${modelo} (código ${status}). Confira, nesta ordem: se o nome do modelo está certo nas variáveis do servidor, se o provedor ainda oferece esse modelo, se a chave tem acesso a ele e se o endereço do provedor está certo. Se houver um provedor reserva para esse uso, é ele que está respondendo.`,
        },
        { onConflict: "id", ignoreDuplicates: true },
      )
      .abortSignal(AbortSignal.timeout(PRAZO_DO_AVISO_MS));
    if (error) throw new Error(error.message);
  } catch (e) {
    avisados.delete(id);
    logger.error("[ia] aviso de modelo recusado não gravado", e, { provedor, modelo });
  }
  return true;
}

/** O mesmo, a partir da resposta recusada. Só lê o corpo quando o código sozinho não basta. */
export async function avisarSeRespostaSemModelo(
  provedor: string,
  modelo: string,
  res: Response,
): Promise<boolean> {
  const corpo =
    res.status === 400 || res.status === 403
      ? await lerBytesAte(res, TETO_DO_CORPO_BYTES).catch(() => null)
      : null;
  return avisarSeModeloSumiu(
    provedor,
    modelo,
    res.status,
    corpo ? new TextDecoder().decode(corpo) : "",
  );
}
