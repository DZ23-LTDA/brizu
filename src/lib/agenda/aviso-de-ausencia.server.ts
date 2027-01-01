import { rotuloDoPeriodo } from "@/lib/agenda/bloqueio";
import { logger } from "@/lib/infra/logger";
import { resumoDoErro } from "@/lib/infra/resumo-do-erro";
import {
  corpoDoPush,
  TITULO_DO_PUSH_AUSENCIA,
  TITULO_DO_PUSH_PEDIDO_DE_FOLGA,
} from "@/lib/infra/titulos-de-push";
import { linkParaATelaDaLoja } from "@/lib/loja/link-para-a-tela";

/** Quem resolve os horários. Colega não é avisado da ausência de ninguém. */
const QUEM_OPERA = ["owner", "admin", "manager", "reception"] as const;
/** Quem responde um pedido de folga. */
const GESTAO = ["owner", "admin", "manager"] as const;

/**
 * Push à equipe quando alguém não vem, ou pede folga. O motivo fica de fora: pode ser dado de saúde.
 * A ausência já está gravada e aparece na agenda: falha aqui vai para o log.
 */
export async function avisarEquipeDaAusencia(ausenciaId: string, autorId: string): Promise<void> {
  try {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data: raw, error } = await supabaseAdmin.rpc("brizu_ausencia_para_avisar", {
      _ausencia_id: ausenciaId,
    });
    if (error) throw error;
    const a = raw as {
      shop_id: string;
      dono: string | null;
      fuso: string;
      profissional: string;
      tipo: "hoje" | "folga";
      situacao: "pedida" | "ativa";
      inicio: string;
      fim: string;
      marcados: number;
    } | null;
    if (!a) return;
    const pedido = a.situacao === "pedida";
    const { data: equipe, error: erroDaEquipe } = await supabaseAdmin
      .from("shop_members")
      .select("user_id")
      .eq("shop_id", a.shop_id)
      .in("role", pedido ? GESTAO : QUEM_OPERA);
    if (erroDaEquipe) throw erroDaEquipe;
    const pessoas = new Set((equipe ?? []).map((m) => m.user_id));
    if (a.dono) pessoas.add(a.dono);
    pessoas.delete(autorId);

    const horarios =
      a.marcados === 1 ? "1 horário para resolver." : `${a.marcados} horários para resolver.`;
    const corpo =
      a.tipo === "hoje"
        ? `${a.profissional} não vem hoje.${a.marcados > 0 ? ` ${horarios}` : ""}`
        : corpoDoPush([a.profissional, rotuloDoPeriodo(a.inicio, a.fim, a.fuso)]);
    const { sendPushToUser } = await import("@/lib/infra/push.server");
    const envios = await Promise.allSettled(
      [...pessoas].map((pessoa) =>
        sendPushToUser(pessoa, {
          title: pedido ? TITULO_DO_PUSH_PEDIDO_DE_FOLGA : TITULO_DO_PUSH_AUSENCIA,
          body: corpo,
          tag: `ausencia-${ausenciaId}`,
          url: linkParaATelaDaLoja(a.shop_id, "agenda"),
        }),
      ),
    );
    const falhas = envios.filter((e) => e.status === "rejected").length;
    if (falhas > 0) logger.warn("[ausencia] parte da equipe não recebeu o push", { falhas });
  } catch (e) {
    logger.error("[ausencia] a equipe não recebeu o push", resumoDoErro(e));
  }
}
