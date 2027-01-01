/**
 * Convite de retorno por WhatsApp (3484). O banco monta a lista (aceite de divulgação, horário do estabelecimento, uma divulgação
 * por pessoa em 7 dias) e confere tudo de novo no instante do envio. Divide com as campanhas o limite de mensagens por minuto.
 * Resposta incerta nunca se repete: a mensagem pode ter saído. Nenhum dado pessoal vai para o log.
 */
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { oferta } from "@/lib/atendimento/finalidade-do-envio";
import { conviteDeRetorno } from "@/lib/atendimento/mensagens-whatsapp";
import {
  LOJAS_AO_MESMO_TEMPO,
  PAUSA_ENTRE_ENVIOS_DA_LOJA_MS,
} from "@/lib/atendimento/pedidos-de-avaliacao";
import { MOTIVO_ENVIO_BLOQUEADO } from "@/lib/atendimento/portao-do-envio.server";
import { paraEnvioWhatsApp } from "@/lib/comum/phone";
import { origemDoSite } from "@/lib/config/publico";
import { logger } from "@/lib/infra/logger";
import { resumoDoErro } from "@/lib/infra/resumo-do-erro";
import { enderecoDoRetorno } from "@/lib/link-de-agendamento";
import { CAMPANHA_ENVIOS_POR_MINUTO } from "@/lib/realtime/campanha-whatsapp.server";
import { OutboxDeliveryUncertainError } from "@/lib/realtime/delivery-uncertain.server";

/** Teto da rodada, que roda a cada minuto: o que sobrar volta quando a reserva de 5 minutos vencer. */
const TEMPO_DA_RODADA_MS = 20_000;
const CONVITES_POR_RODADA = 100;
/** Recusas que valem só para aquela pessoa. As outras (conexão, chave, limite) param o estabelecimento nesta rodada. */
const RECUSA_DA_PESSOA = /:(numero|formato|pedido|janela)$/;

type Convite = {
  id: string;
  shop_id: string;
  client_id: string;
  nome: string | null;
  telefone: string;
  loja: string;
  slug: string;
  codigo: string;
};
type Resultado = "tentando" | "enviado" | "incerto" | "devolver" | "nao_enviado";
/** "telefone" também encerra o dela; "falhou" também para o estabelecimento. Os dois contam como falha. */
type Desfecho = "enviado" | "nao_enviado" | "telefone" | "pare" | "falhou";

async function registrar(id: string, resultado: Resultado, motivo?: string): Promise<boolean> {
  const gravar = () =>
    supabaseAdmin.rpc("brizu_registrar_envio_do_retorno", {
      _id: id,
      _resultado: resultado,
      _motivo: motivo,
    });
  let r = await gravar();
  // o começo não se repete: a resposta perdida pode ter marcado o envio. O desfecho, sim
  if (r.error && resultado !== "tentando") r = await gravar();
  if (r.error) throw new Error("retorno_record_failed");
  return r.data === true;
}

async function temVez(shopId: string): Promise<boolean> {
  const { data, error } = await supabaseAdmin.rpc("rate_limit_check", {
    _key: `whatsapp-campanha:${shopId}`,
    _limit: CAMPANHA_ENVIOS_POR_MINUTO,
    _window_seconds: 60,
  });
  if (error) throw new Error("retorno_rate_limit_failed");
  const vez = (Array.isArray(data) ? data[0] : data) as { allowed?: boolean } | null;
  return vez?.allowed === true;
}

type Hub = typeof import("@/lib/atendimento/whatsapp-hub.server");

async function enviarUm(c: Convite, hub: Hub): Promise<Desfecho> {
  if (!(await temVez(c.shop_id))) return "pare";
  if (!(await registrar(c.id, "tentando"))) return "nao_enviado";
  const destino = paraEnvioWhatsApp(c.telefone);
  if (!destino) {
    await registrar(c.id, "nao_enviado", "telefone");
    return "telefone";
  }
  try {
    await hub.sendText({
      shopId: c.shop_id,
      to: destino,
      text: conviteDeRetorno({
        nome: c.nome,
        loja: c.loja,
        link: enderecoDoRetorno(origemDoSite(), c.slug, c.codigo),
      }),
      externalId: `retorno:${c.id}`,
      deliveryRetries: 0,
      finalidade: oferta(c.client_id),
    });
  } catch (e) {
    const motivo = e instanceof Error ? e.message : "retorno_delivery_failed";
    if (e instanceof OutboxDeliveryUncertainError) {
      await registrar(c.id, "incerto", motivo);
      return "falhou";
    }
    if (motivo === MOTIVO_ENVIO_BLOQUEADO || RECUSA_DA_PESSOA.test(motivo)) {
      await registrar(c.id, "nao_enviado", motivo === MOTIVO_ENVIO_BLOQUEADO ? "aceite" : motivo);
      return "nao_enviado";
    }
    await registrar(c.id, "devolver", motivo);
    return "falhou";
  }
  await registrar(c.id, "enviado");
  return "enviado";
}

export async function enviarConvitesDeRetorno() {
  const { data, error } = await supabaseAdmin.rpc("brizu_retornos_a_enviar", {
    _limite: CONVITES_POR_RODADA,
  });
  if (error || !Array.isArray(data)) throw new Error("retorno_queue_read_failed");
  const porLoja = new Map<string, Convite[]>();
  for (const convite of data as unknown as Convite[]) {
    porLoja.set(convite.shop_id, [...(porLoja.get(convite.shop_id) ?? []), convite]);
  }
  const filas = [...porLoja.values()];
  const hub = await import("@/lib/atendimento/whatsapp-hub.server");
  // falhas: envio que deu errado ou telefone que não serve; recusa da pessoa e "não pode mais" não contam
  const resumo = { enviados: 0, naoEnviados: 0, depois: 0, falhas: 0 };
  const limite = Date.now() + TEMPO_DA_RODADA_MS;

  // um estabelecimento não espera o outro; dentro de cada um, um por vez e com pausa
  const atender = async (fila: Convite[]) => {
    for (const [i, convite] of fila.entries()) {
      let desfecho: Desfecho = "pare";
      if (Date.now() < limite) {
        try {
          desfecho = await enviarUm(convite, hub);
        } catch (erro) {
          desfecho = "falhou";
          logger.error("[convite-de-retorno] item falhou", { erro: resumoDoErro(erro) });
        }
      }
      if (desfecho === "falhou" || desfecho === "telefone") resumo.falhas++;
      if (desfecho === "pare" || desfecho === "falhou") {
        resumo.depois += fila.length - i;
        return;
      }
      if (desfecho !== "enviado") resumo.naoEnviados++;
      else {
        resumo.enviados++;
        await new Promise((pronto) => setTimeout(pronto, PAUSA_ENTRE_ENVIOS_DA_LOJA_MS));
      }
    }
  };
  let proxima = 0;
  await Promise.all(
    Array.from({ length: Math.min(LOJAS_AO_MESMO_TEMPO, filas.length) }, async () => {
      while (proxima < filas.length) await atender(filas[proxima++]!);
    }),
  );
  return resumo;
}
