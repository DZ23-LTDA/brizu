/**
 * Os avisos da saída sem o aplicativo autenticador (20261124003538): a cada passo, por todos os meios da conta. O e-mail sai pela fila do
 * banco; daqui vão o aparelho e o WhatsApp.
 */
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { sendText } from "@/lib/atendimento/evolution.server";
import { pareceInstanciaDeLoja } from "@/lib/atendimento/nome-de-instancia-de-loja";
import { lerAmbiente } from "@/lib/config/ambiente.server";
import { quandoLibera } from "@/lib/conta/pedido-do-numero";
import { logger } from "@/lib/infra/logger";
import { sendPushToUser } from "@/lib/infra/push.server";

export type PassoDaSaida =
  | { passo: "pedida"; libera_em: string }
  | { passo: "cancelada" }
  | { passo: "concluida" };

export function textoDaSaida(p: PassoDaSaida): { titulo: string; texto: string } {
  if (p.passo === "pedida") {
    return {
      titulo: "Pedido para entrar sem o aplicativo",
      texto: `Pediram para entrar na sua conta do Brizu sem o aplicativo autenticador. O pedido libera em ${quandoLibera(p.libera_em)}. Se não foi você, abra o Brizu e toque em “Cancelar o pedido”.`,
    };
  }
  if (p.passo === "cancelada") {
    return {
      titulo: "Pedido cancelado",
      texto:
        "O pedido para entrar na sua conta do Brizu sem o aplicativo autenticador foi cancelado. Se não foi você quem cancelou, fale com o Brizu: outra pessoa pode estar usando a sua conta.",
    };
  }
  return {
    titulo: "O aplicativo autenticador saiu da sua conta",
    texto:
      "A espera de 7 dias terminou, e a sua conta do Brizu abriu sem o aplicativo autenticador. A senha antiga não vale mais, e os outros aparelhos saíram. Se não foi você, fale com o Brizu agora.",
  };
}

async function peloWhatsapp(conta: string, texto: string) {
  const instancia = lerAmbiente("OTP_WA_INSTANCE");
  // pela instância de um estabelecimento, a equipe leria o aviso
  if (!instancia || pareceInstanciaDeLoja(instancia)) return;
  const { data } = await supabaseAdmin.auth.admin.getUserById(conta);
  if (data?.user?.phone && data.user.phone_confirmed_at) {
    await sendText(instancia, data.user.phone, texto);
  }
}

/** O passo já aconteceu: falha num meio fica no log e não impede os outros. */
export async function avisarSaida(conta: string, passo: PassoDaSaida): Promise<void> {
  const { titulo, texto } = textoDaSaida(passo);
  const envios = await Promise.allSettled([
    sendPushToUser(conta, { title: titulo, body: texto, url: "/app/perfil" }),
    peloWhatsapp(conta, texto),
  ]);
  for (const e of envios) {
    if (e.status === "rejected") {
      logger.error("[segundo-fator] aviso da saída falhou", {
        passo: passo.passo,
        erro: (e.reason as Error).name,
      });
    }
  }
}
