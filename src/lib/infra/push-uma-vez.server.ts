import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { logger } from "@/lib/infra/logger";
import type { sendPushToUser } from "@/lib/infra/push.server";
import { OutboxDeliveryUncertainError } from "@/lib/realtime/delivery-uncertain.server";

type Situacao = "enviado" | "falhou" | "incerto";
type Envio = () => ReturnType<typeof sendPushToUser>;

/**
 * Manda o aviso de um evento, uma vez para cada conta, todas ao mesmo tempo. O banco anota a conta
 * ANTES do envio: a repetição do evento só alcança quem falhou com certeza (`falha`). Se não dá para
 * saber se saiu, a pessoa não recebe de novo.
 */
export async function enviarUmaVez(eventoId: string, envios: Map<string, Envio>) {
  const total = { recipients: 0, subscriptions: 0, sent: 0, incertos: 0, falha: null as unknown };
  if (envios.size === 0) return total;
  const reserva = await supabaseAdmin.rpc("brizu_reservar_avisos", {
    _evento: eventoId,
    _contas: [...envios.keys()],
  });
  if (reserva.error || !reserva.data) throw new Error("push_reserva_dos_avisos_falhou");

  const situacoes: Record<string, Situacao> = {};
  await Promise.all(
    reserva.data.map(async (conta) => {
      try {
        const envio = await envios.get(conta)!();
        if (!envio.configured) throw new Error("push_not_configured");
        situacoes[conta] = "enviado";
        total.subscriptions += envio.subscriptions;
        total.sent += envio.sent;
      } catch (erro) {
        const incerto = erro instanceof OutboxDeliveryUncertainError;
        situacoes[conta] = incerto ? "incerto" : "falhou";
        if (incerto) total.incertos++;
        else total.falha ??= erro;
      }
    }),
  );
  total.recipients = reserva.data.length;
  if (total.recipients === 0) return total;

  // sem a anotação, a conta fica como "enviando" e não é repetida: insiste enquanto o banco volta
  for (const espera of [0, 1_000, 5_000, 15_000]) {
    if (espera) await new Promise((r) => setTimeout(r, espera));
    const anotado = await supabaseAdmin.rpc("brizu_anotar_avisos", {
      _evento: eventoId,
      _situacoes: situacoes,
    });
    if (!anotado.error) return total;
  }
  logger.error("[push] situação dos avisos não foi gravada", new Error("push_anotacao_falhou"));
  // alguém ficou sem o aviso e a fila não saberia quem: o evento fica para conferência, não como entregue
  if (total.falha) throw new OutboxDeliveryUncertainError("push_anotacao_falhou");
  return total;
}
