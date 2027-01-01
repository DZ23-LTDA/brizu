import { logger } from "@/lib/infra/logger";
import { resumoDoErro } from "@/lib/infra/resumo-do-erro";

/**
 * Vigia das rotinas (20261124003660): a rota de uma rotina registra que terminou bem. O pg_cron só sabe que o pedido
 * saiu, então quem diz que deu certo é a rota: resposta 2xx, sem ok: false e sem falha que ela mesma aponte.
 * Terminar com alguns itens que falharam ainda é terminar: a contagem vai junto (`falhas`).
 */
type Corpo = Record<string, unknown>;
type Rotina =
  | string
  | { nome: string; falhou?: (corpo: Corpo) => boolean; falhas?: (corpo: Corpo) => number };

/** null = não terminou bem. */
async function falhasParciais(resposta: Response, rotina: Rotina): Promise<number | null> {
  if (!resposta.ok) return null;
  const corpo = (await resposta
    .clone()
    .json()
    .catch(() => null)) as Corpo | null;
  if (!corpo || corpo.ok === false) return null;
  if (typeof rotina === "string") return 0;
  if (rotina.falhou?.(corpo)) return null;
  return rotina.falhas?.(corpo) || 0;
}

/** Soma os contadores de falha que o corpo trouxer; o que não veio vale zero. */
export function somaDeFalhas(...contadores: unknown[]): number {
  return contadores.reduce<number>((soma, n) => soma + (Number(n) || 0), 0);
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
      const falhas = await falhasParciais(resposta, rotina);
      if (falhas !== null) {
        const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
        const { data, error } = await supabaseAdmin.rpc("brizu_rotina_ok", {
          _nome: nome,
          _falhas: falhas,
        });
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
