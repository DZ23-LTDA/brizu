import { logger } from "@/lib/infra/logger";
import { resumoDoErro } from "@/lib/infra/resumo-do-erro";

/**
 * Vigia das rotinas (20261124003454): a rota de uma rotina registra que terminou bem. O pg_cron só sabe que o pedido
 * saiu, então quem diz que deu certo é a rota: resposta 2xx, sem ok: false e sem falha que ela mesma aponte.
 */
type Rotina = string | { nome: string; falhou: (corpo: Record<string, unknown>) => boolean };

async function terminouBem(resposta: Response, rotina: Rotina): Promise<boolean> {
  if (!resposta.ok) return false;
  const corpo = (await resposta
    .clone()
    .json()
    .catch(() => null)) as Record<string, unknown> | null;
  if (!corpo || corpo.ok === false) return false;
  return typeof rotina === "string" || !rotina.falhou(corpo);
}

/** Havia trabalho e nada saiu (ou o resumo nem veio): a fila está parada. Um item ruim no meio dos que saíram não é. */
export function nadaSaiu(resumo: unknown): boolean {
  if (resumo == null) return true;
  const { enviados, depois } = resumo as { enviados?: number; depois?: number };
  return Number(depois) > 0 && !enviados;
}

type Contexto = { request: Request };

export function vigiada(rotina: Rotina, rota: (contexto: Contexto) => Promise<Response>) {
  return async (contexto: Contexto): Promise<Response> => {
    const resposta = await rota(contexto);
    const nome = typeof rotina === "string" ? rotina : rotina.nome;
    // o registro nunca muda a resposta: sem ele, a conferência acusa a rotina como atrasada
    try {
      if (await terminouBem(resposta, rotina)) {
        const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
        const { data, error } = await supabaseAdmin.rpc("brizu_rotina_ok", { _nome: nome });
        // false sem erro: o banco não tem linha para este nome
        if (error || data === false) {
          const erro = error ? resumoDoErro(error) : "rotina fora da lista";
          logger.warn("[vigia] fim não registrado", { rotina: nome, erro });
        }
      }
    } catch (erro) {
      logger.warn("[vigia] fim não registrado", { rotina: nome, erro: resumoDoErro(erro) });
    }
    return resposta;
  };
}
