/**
 * Link do horário (F27-2 B1): o lembrete leva um token aleatório; no banco fica
 * só o SHA-256. O token viaja depois do "#", que o navegador não manda para o
 * servidor: não entra em log de acesso, referrer nem prévia de link.
 */
import { createHash, randomBytes } from "node:crypto";

import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { logger } from "@/lib/infra/logger";

export function hashDoToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

/** O texto como o banco guarda a mensagem: a mesma troca do gatilho brizu_esconder_codigo_do_link (20261124002540). */
export function comCodigoEscondido(texto: string): string {
  return texto.replace(/(\/horario#t=)[A-Za-z0-9_-]+/g, "$1…");
}

/** Endereço pronto; null quando não deu para criar (a mensagem sai sem ele). */
export async function criarLinkDoHorario(
  appointmentId: string,
  origem: string | null,
): Promise<string | null> {
  if (!origem) return null;
  const token = randomBytes(32).toString("base64url");
  try {
    const { data, error } = await supabaseAdmin.rpc("brizu_criar_link_do_horario", {
      _appointment_id: appointmentId,
      _hash: hashDoToken(token),
    });
    if (error) logger.warn("link do horário não criado", { erro: error.message });
    if (error || !data) return null;
  } catch (e) {
    logger.warn("link do horário não criado", { erro: e instanceof Error ? e.message : String(e) });
    return null;
  }
  return `${origem.replace(/\/+$/, "")}/horario#t=${token}`;
}
