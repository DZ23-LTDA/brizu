import { rotuloDoPeriodo, rotuloDosMarcados } from "@/lib/agenda/bloqueio";
import { logger } from "@/lib/infra/logger";
import { resumoDoErro } from "@/lib/infra/resumo-do-erro";
import { corpoDoPush, TITULO_DO_PUSH_BLOQUEIO_DA_EQUIPE } from "@/lib/infra/titulos-de-push";
import { linkParaATelaDaLoja } from "@/lib/loja/link-para-a-tela";

const PAPEIS_DA_GESTAO = ["owner", "admin", "manager"] as const;

/**
 * Push para a gestão quando um profissional bloqueia a própria agenda: quem e quando. O motivo fica de fora
 * (atestado é dado de saúde, e a notificação aparece com a tela bloqueada): ele está na lista de bloqueios.
 *
 * O bloqueio já está gravado e o sino da gestão mostra de qualquer jeito (brizu_bloqueios_da_equipe_a_ver):
 * falha aqui vai para o log e nunca vira erro para quem bloqueou.
 */
export async function avisarGestaoDoBloqueio(bloqueioId: string, autorId: string): Promise<void> {
  try {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data: bloqueio, error } = await supabaseAdmin
      .from("barber_schedule_blocks")
      .select(
        "shop_id, professional_id, starts_at, ends_at, professional:professionals(name), shop:shops(owner_id, timezone)",
      )
      .eq("id", bloqueioId)
      .maybeSingle();
    if (error) throw error;
    if (!bloqueio?.shop) return;
    const { data: gestao, error: erroDaEquipe } = await supabaseAdmin
      .from("shop_members")
      .select("user_id")
      .eq("shop_id", bloqueio.shop_id)
      .in("role", PAPEIS_DA_GESTAO);
    if (erroDaEquipe) throw erroDaEquipe;

    const pessoas = new Set((gestao ?? []).map((m) => m.user_id));
    if (bloqueio.shop.owner_id) pessoas.add(bloqueio.shop.owner_id);
    // quem é da gestão e atende não é avisado do que ele mesmo lançou
    pessoas.delete(autorId);

    // quem está marcado embaixo, contado agora; só o número vai para a notificação
    let marcados = 0;
    if (bloqueio.professional_id) {
      const { count, error: erroDosMarcados } = await supabaseAdmin
        .from("appointments")
        .select("id", { count: "exact", head: true })
        .eq("professional_id", bloqueio.professional_id)
        .in("status", ["pending", "confirmed"])
        .gt("ends_at", new Date().toISOString())
        .gt("ends_at", bloqueio.starts_at)
        .lt("starts_at", bloqueio.ends_at);
      // sem a contagem o aviso sai mesmo assim
      if (erroDosMarcados)
        logger.warn("[bloqueio] os marcados não foram contados", resumoDoErro(erroDosMarcados));
      marcados = count ?? 0;
    }

    const { sendPushToUser } = await import("@/lib/infra/push.server");
    const envios = await Promise.allSettled(
      [...pessoas].map((pessoa) =>
        sendPushToUser(pessoa, {
          title: TITULO_DO_PUSH_BLOQUEIO_DA_EQUIPE,
          body: corpoDoPush([
            bloqueio.professional?.name,
            rotuloDoPeriodo(bloqueio.starts_at, bloqueio.ends_at, bloqueio.shop!.timezone),
            ...(marcados > 0 ? [rotuloDosMarcados(marcados)] : []),
          ]),
          tag: `bloqueio-${bloqueioId}`,
          url: linkParaATelaDaLoja(bloqueio.shop_id, "agenda"),
        }),
      ),
    );
    const falhas = envios.filter((e) => e.status === "rejected");
    if (falhas.length > 0) {
      logger.warn("[bloqueio] parte da gestão não recebeu o push", {
        falhas: falhas.length,
        de: envios.length,
      });
    }
  } catch (e) {
    logger.error("[bloqueio] a gestão não recebeu o push", resumoDoErro(e));
  }
}
