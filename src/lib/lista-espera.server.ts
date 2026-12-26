import { OPERACIONAL } from "@/lib/atendimento/finalidade-do-envio";
import { logger } from "@/lib/infra/logger";
import { fichasAConferir } from "@/lib/atendimento/ficha-a-conferir.server";
import { ofertaDeVaga } from "@/lib/atendimento/mensagens-whatsapp";
import { MOTIVO_TELEFONE_FORA_DO_PADRAO, paraEnvioWhatsApp } from "@/lib/comum/phone";
import { avisoDoFuso } from "@/lib/loja/fuso-da-loja";

/**
 * Oferta de uma vaga aberta para a lista de espera da loja — o único lugar
 * dessa regra. Chamado pela fila (`outbox_events`, canal `lista_espera`), que o
 * gatilho de status enfileira em TODO cancelamento de horário em aberto, e pela
 * ação manual da equipe.
 *
 * Idempotente e segura em concorrência: cada candidato é RESERVADO antes do
 * envio (`waiting` → `offered` com condição no próprio UPDATE); só quem ganhou
 * a reserva envia. Resultado de envio que não seja "enviado" NÃO devolve o
 * candidato à fila: o provedor pode ter entregue, e uma nova tentativa mandaria
 * a oferta de novo. Prefere-se perder uma oferta (fica no log) a duplicá-la; a
 * fila também não repete este canal (o tratador não lança por falha de envio).
 */
export async function oferecerVagaParaListaDeEspera(vaga: {
  shopId: string;
  slotStart: string;
  slotEnd: string;
  serviceId?: string | null;
  professionalId?: string | null;
}): Promise<{ offered: number; falhas: number }> {
  const { supabaseAdmin: admin } = await import("@/integrations/supabase/client.server");
  let q = admin
    .from("barber_waiting_list")
    .select("id, client_id, clients(id, name, phone), services(name)")
    .eq("shop_id", vaga.shopId)
    .eq("status", "waiting")
    .lte("window_start", vaga.slotStart)
    .gte("window_end", vaga.slotEnd)
    .order("created_at", { ascending: true })
    .limit(5);
  if (vaga.serviceId) q = q.or(`service_id.eq.${vaga.serviceId},service_id.is.null`);
  if (vaga.professionalId)
    q = q.or(`professional_id.eq.${vaga.professionalId},professional_id.is.null`);

  const { data: candidatos, error } = await q;
  if (error) throw new Error(`lista_espera_leitura: ${error.message}`);
  if (!candidatos || candidatos.length === 0) return { offered: 0, falhas: 0 };

  // antes de reservar qualquer candidato: sem o fuso da loja a fila tenta de novo, nunca oferece
  // a vaga na hora errada
  const { data: loja, error: erroLoja } = await admin
    .from("shops")
    .select("timezone")
    .eq("id", vaga.shopId)
    .maybeSingle();
  if (erroLoja || !loja) throw new Error(`lista_espera_loja: ${erroLoja?.message ?? "sem linha"}`);
  const quando = dataHora(vaga.slotStart, loja.timezone);

  const { sendText } = await import("./atendimento/whatsapp-hub.server");
  let offered = 0;
  let falhas = 0;
  // número parado: a oferta sai sem o nome (3279)
  const semNome = await fichasAConferir(
    (candidatos as unknown as Array<{ clients: { id: string } | null }>).flatMap((c) =>
      c.clients ? [c.clients.id] : [],
    ),
  );
  for (const c of candidatos) {
    const linha = c as unknown as {
      id: string;
      clients: { id: string; name: string; phone: string } | null;
      services: { name: string } | null;
    };
    // a regra única do envio (F23, 20261124002390): ficha fora do padrão não
    // recebe, nunca ganha um 55 inventado
    const telefone = paraEnvioWhatsApp(linha.clients?.phone);
    if (!telefone) {
      if (linha.clients?.phone)
        logger.info("[lista-espera] oferta pulada", {
          esperaId: linha.id,
          motivo: MOTIVO_TELEFONE_FORA_DO_PADRAO,
        });
      continue;
    }

    // reserva: só quem muda waiting → offered envia (duas filas ou um clique
    // repetido nunca mandam a mesma oferta duas vezes)
    const { data: reservado, error: erroReserva } = await admin
      .from("barber_waiting_list")
      .update({ status: "offered", offered_at: new Date().toISOString() })
      .eq("id", linha.id)
      .eq("status", "waiting")
      .select("id")
      .maybeSingle();
    if (erroReserva) {
      // nada foi reservado ainda: a fila pode tentar de novo com segurança.
      // Depois de alguma reserva, parar aqui e encerrar o evento (nova tentativa
      // ofereceria a mesma vaga aos próximos da lista)
      if (offered === 0 && falhas === 0)
        throw new Error(`lista_espera_reserva: ${erroReserva.message}`);
      falhas++;
      logger.warn("[lista-espera] reserva falhou depois de ofertas; evento encerrado", {
        id: linha.id,
      });
      break;
    }
    if (!reservado) continue;

    const aConferir = !!linha.clients && semNome.has(linha.clients.id);
    const texto = ofertaDeVaga({
      // nem o nome nem o serviço que talvez outra pessoa tenha pedido
      nome: aConferir ? null : linha.clients?.name,
      servico: aConferir ? null : linha.services?.name,
      quando,
    });
    try {
      // chave por OFERTA (candidato + vaga): outra vaga no futuro é outra mensagem
      const r = await sendText({
        to: telefone,
        text: texto,
        shopId: vaga.shopId,
        externalId: `waitlist:${linha.id}:${vaga.slotStart}`,
        finalidade: OPERACIONAL,
      });
      if ((r as { status?: string } | undefined)?.status === "sent") offered++;
      else {
        falhas++;
        logger.warn("[lista-espera] envio sem confirmação; oferta não repetida", { id: linha.id });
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
