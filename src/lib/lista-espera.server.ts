import { OPERACIONAL } from "@/lib/atendimento/finalidade-do-envio";
import { fichasAConferir } from "@/lib/atendimento/ficha-a-conferir.server";
import { ofertaDeVaga } from "@/lib/atendimento/mensagens-whatsapp";
import { MOTIVO_TELEFONE_FORA_DO_PADRAO, paraEnvioWhatsApp } from "@/lib/comum/phone";
import { logger } from "@/lib/infra/logger";
import { getPublicAppUrl } from "@/lib/infra/public-url";
import { enderecoDeAgendarComDia } from "@/lib/link-de-agendamento";
import { avisoDoFuso } from "@/lib/loja/fuso-da-loja";
import { diaNaLoja, hojeNaLoja } from "@/lib/shop-clock";

/**
 * Avisa a lista de espera da vaga que um cancelamento abriu. Chamado só pela fila (`outbox_events`, canal
 * `lista_espera`), que o gatilho de status enfileira em TODO cancelamento de horário em aberto.
 *
 * Quem avisar é decisão do banco (brizu_ofertas_da_vaga), que escolhe e marca. Se o processo cair no meio, a repetição da
 * fila recebe as mesmas pessoas, e a chave durável do envio só deixa sair o que ainda não saiu. O envio que falha não é
 * repetido (o provedor pode ter entregue): a pessoa continua na lista e recebe a próxima vaga.
 */
export async function oferecerVagaParaListaDeEspera(vaga: {
  shopId: string;
  appointmentId: string;
}): Promise<{ offered: number; falhas: number }> {
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  const { data: ofertas, error } = await supabaseAdmin.rpc("brizu_ofertas_da_vaga", {
    _shop_id: vaga.shopId,
    _appointment_id: vaga.appointmentId,
  });
  if (error) throw new Error(`lista_espera_ofertas: ${error.message}`);
  if (!ofertas?.length) return { offered: 0, falhas: 0 };

  const { sendText } = await import("./atendimento/whatsapp-hub.server");
  let offered = 0;
  let falhas = 0;
  // número parado (3279): nem o nome nem o serviço que talvez outra pessoa tenha pedido
  const aConferir = await fichasAConferir(ofertas.map((o) => o.cliente));
  for (const o of ofertas) {
    // a regra única do envio (F23, 20261124002390): ficha fora do padrão não recebe, nunca ganha um 55 inventado
    const telefone = paraEnvioWhatsApp(o.telefone);
    if (!telefone) {
      logger.info("[lista-espera] oferta pulada", {
        esperaId: o.espera_id,
        motivo: MOTIVO_TELEFONE_FORA_DO_PADRAO,
      });
      continue;
    }
    // número bloqueado pela gerência (3436), conferido na hora do envio; sem a resposta, não envia
    const bloqueio = await supabaseAdmin.rpc("brizu_numero_bloqueado", {
      _shop_id: vaga.shopId,
      _telefone: telefone,
    });
    if (bloqueio.error || typeof bloqueio.data !== "boolean") {
      falhas++;
      logger.warn("[lista-espera] bloqueio do número não conferido; oferta não enviada", {
        id: o.espera_id,
      });
      continue;
    }
    if (bloqueio.data) {
      logger.info("[lista-espera] oferta pulada", {
        esperaId: o.espera_id,
        motivo: "numero_bloqueado",
      });
      continue;
    }
    // a ficha pode ter sido arquivada entre a escolha e este envio; sem a resposta, não envia
    const ficha = await supabaseAdmin
      .from("clients")
      .select("archived_at")
      .eq("id", o.cliente)
      .maybeSingle();
    if (ficha.error) {
      falhas++;
      logger.warn("[lista-espera] ficha não conferida; oferta não enviada", { id: o.espera_id });
      continue;
    }
    if (!ficha.data || ficha.data.archived_at) {
      logger.info("[lista-espera] oferta pulada", {
        esperaId: o.espera_id,
        motivo: "ficha_arquivada",
      });
      continue;
    }
    try {
      const r = await sendText({
        to: telefone,
        text: ofertaDeVaga({
          nome: aConferir.has(o.cliente) ? null : o.nome,
          servico: aConferir.has(o.cliente) ? null : o.servico,
          quando: dataHora(o.inicio, o.fuso),
          link: o.reserva_online
            ? getPublicAppUrl() +
              enderecoDeAgendarComDia(
                o.slug,
                diaNaLoja(o.inicio, o.fuso),
                hojeNaLoja(new Date(), o.fuso),
              )
            : null,
        }),
        shopId: vaga.shopId,
        // chave por OFERTA (pessoa na lista + vaga): outra vaga é outra mensagem
        externalId: `waitlist:${o.espera_id}:${vaga.appointmentId}`,
        finalidade: OPERACIONAL,
      });
      if ((r as { status?: string } | undefined)?.status === "sent") offered++;
      else {
        falhas++;
        logger.warn("[lista-espera] envio sem confirmação; oferta não repetida", {
          id: o.espera_id,
        });
      }
    } catch (e) {
      falhas++;
      logger.warn("[lista-espera] envio falhou; oferta não repetida", e);
    }
  }
  return { offered, falhas };
}

function dataHora(iso: string, fuso: string): string {
  const texto = new Date(iso).toLocaleString("pt-BR", {
    timeZone: fuso,
    day: "2-digit",
    month: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
  return texto + avisoDoFuso(iso, fuso);
}
