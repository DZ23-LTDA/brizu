import { conviteParaAvaliar } from "@/lib/atendimento/mensagens-whatsapp";
import { lerAmbiente } from "@/lib/config/ambiente.server";
import { logger } from "@/lib/infra/logger";
import { avaliacao } from "@/lib/atendimento/finalidade-do-envio";
import { consultarPortao } from "@/lib/atendimento/portao-do-envio.server";
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { deliverAppointmentMessage } from "@/lib/appointment-delivery.server";
// Cron: pede avaliação 2h após appointment.status='completed'. Claim persistido por atendimento.
// pg_cron chama este endpoint de hora em hora (migração 20261124002850).
import { createFileRoute } from "@tanstack/react-router";
import { checkRateLimit, getClientIp, tooManyRequests } from "@/lib/infra/rate-limit.server";
import { origemDoSite } from "@/lib/config/publico";
import { paraEnvioWhatsApp } from "@/lib/comum/phone";
import { conferirSegredoDoPedido } from "@/lib/seguranca/assinatura.server";
import {
  DESCARTES_POR_ATUALIZACAO,
  DESCARTES_POR_EXECUCAO,
  LEITURAS_POR_EXECUCAO,
  LINHAS_POR_LEITURA,
  LOJAS_AO_MESMO_TEMPO,
  MAX_LOJAS_EXCLUIDAS_NA_LEITURA,
  ORCAMENTO_DA_EXECUCAO_MS,
  PAUSA_ENTRE_ENVIOS_DA_LOJA_MS,
  PEDIDOS_POR_LOJA,
  VALIDADE_DO_PEDIDO_DIAS,
  dentroDoHorarioDeEnvio,
  horaNoFusoDaLoja,
} from "@/lib/atendimento/pedidos-de-avaliacao";
import { vigiada } from "@/lib/infra/rotina-vigiada.server";

const DIA_MS = 24 * 60 * 60 * 1000;

type Atendimento = {
  id: string;
  shop_id: string;
  client_id: string | null;
  starts_at: string;
  shops: { name: string; slug: string; timezone: string | null } | null;
  clients: { name: string | null; phone: string | null } | null;
};

const ROTINA = {
  nome: "brizu-pedidos-de-avaliacao",
  falhou: (c: Record<string, unknown>) => Number(c.falhas) > 0 && !c.sent,
  falhas: (c: Record<string, unknown>) => Number(c.falhas),
};

type Contagem = {
  sent: number;
  skipped: number;
  recoveryRequired: number;
  replayed: number;
  /** atendimentos que ficaram para a próxima execução (orçamento de tempo esgotado) */
  adiados: number;
  /** nada saiu por falha nossa (portão fora, provedor sem configuração) */
  falhas: number;
};

const esperar = (ms: number) => new Promise<void>((resolver) => setTimeout(resolver, ms));

/**
 * Lê os atendimentos elegíveis de forma justa entre as lojas: cada leitura segue DEPOIS da última
 * linha lida (cursor por horário e id, nunca a mesma página de novo) e deixa de trazer as lojas que
 * já têm o teto da execução (PEDIDOS_POR_LOJA) ou estão fora do horário de envio, então uma loja com
 * fila grande não segura as outras. Nunca marca nada: só lê.
 */
async function lerCandidatos(
  agora: number,
): Promise<
  | { ok: true; porLoja: Map<string, Atendimento[]>; lojasForaDoHorario: number; noTeto: boolean }
  | { ok: false }
> {
  const cutoff = new Date(agora - 2 * 60 * 60 * 1000).toISOString();
  const validade = new Date(agora - VALIDADE_DO_PEDIDO_DIAS * DIA_MS).toISOString();
  const porLoja = new Map<string, Atendimento[]>();
  const fora = new Set<string>();
  const cheias = new Set<string>();
  const vistos = new Set<string>();
  let cursor: { starts_at: string; id: string } | null = null;
  let noTeto = false;

  for (let leitura = 0; leitura < LEITURAS_POR_EXECUCAO; leitura++) {
    // Só atendimento com cliente que TEM telefone (nem nulo nem vazio: o `neq` do PostgREST
    // também descarta o nulo), do mais antigo ao mais novo na janela: quem está sem telefone não
    // ocupa o lote e continua elegível se ganhar telefone dentro dos 14 dias (decisão do
    // orquestrador, 2026-12-02). Quem já recebeu o pedido pelo painel (survey_sent_at) não volta.
    let consulta = supabaseAdmin
      .from("appointments")
      .select(
        "id, shop_id, client_id, starts_at, shops(name, slug, timezone), clients!inner(name, phone)",
      )
      .eq("status", "completed")
      .is("review_request_sent_at", null)
      .is("survey_sent_at", null)
      .neq("clients.phone", "")
      .lte("starts_at", cutoff)
      .gte("starts_at", validade)
      .order("starts_at", { ascending: true })
      .order("id", { ascending: true })
      .limit(LINHAS_POR_LEITURA);
    if (cursor) {
      consulta = consulta.or(
        `starts_at.gt."${cursor.starts_at}",and(starts_at.eq."${cursor.starts_at}",id.gt."${cursor.id}")`,
      );
    }
    // só poupa linhas: quem passar da lista é pulado abaixo, e o cursor é que garante o avanço
    const excluidas = [...fora, ...cheias].slice(0, MAX_LOJAS_EXCLUIDAS_NA_LEITURA);
    if (excluidas.length > 0) {
      consulta = consulta.not("shop_id", "in", `(${excluidas.join(",")})`);
    }
    const { data, error } = await consulta;
    if (error) return { ok: false };
    const pagina = (data ?? []) as unknown as Atendimento[];
    if (pagina.length === 0) break;

    // As linhas atrás do cursor não são relidas NESTA execução: ou entraram na fila da loja, ou são
    // de loja já cheia (20 pedidos) ou fora do horário (nada sai agora). Se um pedido da fila não
    // sair (instância sem conexão, prazo), os da mesma loja atrás do cursor esperam a próxima
    // execução: atraso, nunca perda. A exclusão enviada ao banco (até 100 lojas) só poupa linhas;
    // quem passa dela é pulado no laço abaixo.
    const ultima = pagina[pagina.length - 1]!;
    cursor = { starts_at: ultima.starts_at, id: ultima.id };
    for (const a of pagina) {
      if (vistos.has(a.id)) continue;
      vistos.add(a.id);
      if (fora.has(a.shop_id) || cheias.has(a.shop_id)) continue;
      if (!dentroDoHorarioDeEnvio(agora, a.shops?.timezone)) {
        fora.add(a.shop_id);
        // sem fuso utilizável, não pode passar por "fora do horário" sem aviso: ninguém receberia o pedido
        if (Number.isNaN(horaNoFusoDaLoja(agora, a.shops?.timezone))) {
          logger.warn("[review-requests] fuso da loja inválido ou ausente: o pedido não sai", {
            shopId: a.shop_id,
          });
        }
        continue;
      }
      const lista = porLoja.get(a.shop_id) ?? [];
      lista.push(a);
      porLoja.set(a.shop_id, lista);
      if (lista.length >= PEDIDOS_POR_LOJA) cheias.add(a.shop_id);
    }
    // a leitura veio menor que o pedido: não há mais nada depois dela
    if (pagina.length < LINHAS_POR_LEITURA) break;
    // última leitura permitida e ainda havia mais: o que está depois fica para a próxima execução
    if (leitura === LEITURAS_POR_EXECUCAO - 1) noTeto = true;
  }
  return { ok: true, porLoja, lojasForaDoHorario: fora.size, noTeto };
}

/** O atendimento fica TRATADO (não volta em todo lote) sem ter recebido o pedido. */
async function marcarTratado(a: Atendimento, contagem: Contagem) {
  const tratado = await supabaseAdmin
    .from("appointments")
    .update({ review_request_sent_at: new Date().toISOString() })
    .eq("id", a.id)
    .eq("shop_id", a.shop_id)
    .is("review_request_sent_at", null)
    .select("id")
    .maybeSingle();
  if (tratado.error) {
    logger.error("[review-requests] falha ao marcar pedido tratado", { appointmentId: a.id });
    contagem.recoveryRequired++;
  }
}

/**
 * Um pedido de uma loja. A linha é RESERVADA antes de enviar (survey_sent_at, a marca que o painel
 * também usa: troca condicional no próprio UPDATE): duas execuções ao mesmo tempo, ou a execução e
 * o botão do painel, não mandam o mesmo pedido. A reserva volta quando se sabe que nada saiu.
 */
async function pedirAvaliacao(
  a: Atendimento,
  contagem: Contagem,
  prazo: number,
): Promise<"enviou" | "nao_enviou"> {
  // só número brasileiro válido, com o 55 (a Evolution recebe o número como vem); estrangeiro ou
  // malformado é pulado e registrado sem o número (decisão do orquestrador, 2026-12-02)
  const bruto = a.clients?.phone ?? "";
  const phone = paraEnvioWhatsApp(bruto);
  const shopName = a.shops?.name ?? "a empresa";
  if (!phone) {
    // telefone presente e fora do padrão nunca vai dar certo: o pedido fica TRATADO
    // (review_request_sent_at), para não voltar em todo lote; sem telefone (a consulta já
    // tira) segue elegível
    const invalido = bruto !== "";
    logger.info("[review-requests] envio pulado", {
      appointmentId: a.id,
      motivo: invalido ? "invalid_phone" : "no_phone",
    });
    // pulado conta sempre; falha ao marcar conta à parte (recoveryRequired)
    contagem.skipped++;
    if (invalido) await marcarTratado(a, contagem);
    return "nao_enviou";
  }
  // quem pediu para sair (SAIR, recusa no app ou no balcão) não recebe pedido de avaliação
  // (portão do envio, F27-10): o pedido fica TRATADO. Sem resposta do banco, nada sai e ele volta
  // no próximo lote
  const portao = a.client_id
    ? await consultarPortao(a.shop_id, avaliacao(a.client_id), phone)
    : "indisponivel";
  if (portao !== "liberado") {
    contagem.skipped++;
    logger.info("[review-requests] envio pulado", {
      appointmentId: a.id,
      motivo:
        portao === "bloqueado"
          ? "opt_out"
          : portao === "numero_saiu"
            ? portao
            : "portao_indisponivel",
    });
    // número a confirmar também: o pedido parado não segura a fila
    if (portao === "indisponivel") contagem.falhas++;
    else await marcarTratado(a, contagem);
    return "nao_enviou";
  }

  // o portão pode ter demorado: o envio só COMEÇA dentro do orçamento (nada foi reservado ainda)
  if (Date.now() >= prazo) {
    contagem.adiados++;
    return "nao_enviou";
  }
  const marca = new Date().toISOString();
  const reserva = await supabaseAdmin
    .from("appointments")
    .update({ survey_sent_at: marca })
    .eq("id", a.id)
    .eq("shop_id", a.shop_id)
    .eq("status", "completed")
    .is("survey_sent_at", null)
    .is("review_request_sent_at", null)
    .select("id");
  if (reserva.error) {
    logger.error("[review-requests] falha ao reservar o pedido", { appointmentId: a.id });
    contagem.recoveryRequired++;
    return "nao_enviou";
  }
  if (!reserva.data || reserva.data.length === 0) {
    // outra execução, ou o painel, já tomou este pedido
    contagem.skipped++;
    return "nao_enviou";
  }
  const devolverReserva = async () => {
    // sem devolver, o pedido só sai pelo reenvio da gerência: a rotina AVISA (503), não some calada
    let falhou = false;
    try {
      const devolvida = await supabaseAdmin
        .from("appointments")
        .update({ survey_sent_at: null })
        .eq("id", a.id)
        .eq("shop_id", a.shop_id)
        .eq("survey_sent_at", marca);
      falhou = Boolean(devolvida.error);
    } catch {
      falhou = true;
    }
    if (falhou) {
      logger.error("[review-requests] não devolveu a reserva do pedido que não saiu", {
        appointmentId: a.id,
      });
      contagem.recoveryRequired++;
    }
  };

  const reviewUrl = a.shops?.slug ? `${origemDoSite()}/${a.shops.slug}#avaliar` : "";
  const text = conviteParaAvaliar({ nome: a.clients?.name, loja: shopName, link: reviewUrl });
  try {
    const result = await deliverAppointmentMessage({
      appointmentId: a.id,
      shopId: a.shop_id,
      kind: "review",
      phone,
      text,
      finalidade: avaliacao(a.client_id as string),
    });
    if (result === "sent") {
      contagem.sent++;
      return "enviou";
    }
    if (result === "skipped" || result === "nao_saiu") {
      if (result === "nao_saiu") contagem.falhas++;
      // nada saiu (instância sem conexão, portão): a reserva volta e o pedido segue na fila
      contagem.skipped++;
      await devolverReserva();
    } else if (result === "replayed") {
      contagem.replayed++;
    } else {
      // entrega incerta: a reserva FICA (reenviar por cima poderia duplicar a mensagem)
      contagem.recoveryRequired++;
    }
  } catch (erro) {
    logger.error("[review-requests] delivery persistence failed");
    contagem.recoveryRequired++;
    // a reserva da entrega falhou antes de qualquer envio: certamente nada saiu
    if ((erro as Error | undefined)?.message === "appointment_delivery_claim_failed") {
      await devolverReserva();
    }
  }
  return "nao_enviou";
}

/** Os pedidos de UMA loja, um de cada vez, com pausa entre dois envios, até o fim do orçamento. */
async function atenderLoja(fila: Atendimento[], prazo: number, contagem: Contagem) {
  let jaEnviouAlgum = false;
  for (let i = 0; i < fila.length; i++) {
    if (Date.now() >= prazo) {
      contagem.adiados += fila.length - i;
      return;
    }
    if (jaEnviouAlgum) {
      await esperar(Math.max(0, Math.min(PAUSA_ENTRE_ENVIOS_DA_LOJA_MS, prazo - Date.now())));
      if (Date.now() >= prazo) {
        contagem.adiados += fila.length - i;
        return;
      }
    }
    try {
      const resultado = await pedirAvaliacao(fila[i], contagem, prazo);
      if (resultado === "enviou") jaEnviouAlgum = true;
    } catch {
      // um erro num pedido não derruba os das outras lojas nem o descarte: conta e segue
      logger.error("[review-requests] erro inesperado no pedido", { appointmentId: fila[i].id });
      contagem.recoveryRequired++;
    }
  }
}

/**
 * Atendimentos com mais de 14 dias que nunca receberam o pedido: o pedido já não faz sentido.
 * Vale para todos, inclusive o cliente que continuou SEM telefone: a regra "segue elegível se
 * ganhar telefone" é só dentro dos 14 dias.
 * São marcados como tratados (para não voltarem em toda leitura) e REGISTRADOS, nunca esquecidos.
 * Roda ANTES dos envios e fora do orçamento de tempo dos envios: com fila cheia o descarte não
 * pode ficar sem vez.
 */
async function descartarVencidos(agora: number): Promise<{ total: number; falhou: boolean }> {
  const limite = new Date(agora - VALIDADE_DO_PEDIDO_DIAS * DIA_MS).toISOString();
  const vencidos = await supabaseAdmin
    .from("appointments")
    .select("id, shop_id")
    .eq("status", "completed")
    .is("review_request_sent_at", null)
    .is("survey_sent_at", null)
    .lt("starts_at", limite)
    .order("starts_at", { ascending: true })
    .order("id", { ascending: true })
    .limit(DESCARTES_POR_EXECUCAO);
  if (vencidos.error) {
    logger.error("[review-requests] falha ao ler os pedidos vencidos");
    return { total: 0, falhou: true };
  }
  const linhas = (vencidos.data ?? []) as Array<{ id: string; shop_id: string }>;
  const descartados: Array<{ id: string; shop_id: string }> = [];
  let falhou = false;
  // poucos ids por atualização: a lista vai na linha do pedido e passa do limite do proxy com 200
  for (let i = 0; i < linhas.length; i += DESCARTES_POR_ATUALIZACAO) {
    const marcados = await supabaseAdmin
      .from("appointments")
      .update({ review_request_sent_at: new Date(agora).toISOString() })
      .in(
        "id",
        linhas.slice(i, i + DESCARTES_POR_ATUALIZACAO).map((l) => l.id),
      )
      .eq("status", "completed")
      .is("review_request_sent_at", null)
      .is("survey_sent_at", null) // o painel ou outra execução pode ter reservado entre a leitura e aqui
      .select("id, shop_id");
    if (marcados.error) {
      logger.error("[review-requests] falha ao descartar os pedidos vencidos");
      falhou = true;
      break;
    }
    descartados.push(...((marcados.data ?? []) as Array<{ id: string; shop_id: string }>));
  }
  if (descartados.length > 0) {
    // o registro do que foi descartado: quantos, de quais lojas e os primeiros ids (sem dado pessoal)
    logger.info("[review-requests] pedidos descartados por passar de 14 dias", {
      motivo: "expired",
      quantidade: descartados.length,
      lojaIds: [...new Set(descartados.map((d) => d.shop_id))].slice(0, 50),
      appointmentIds: descartados.slice(0, 50).map((d) => d.id),
    });
  }
  return { total: descartados.length, falhou };
}

export const Route = createFileRoute("/api/public/hooks/review-requests")({
  server: {
    handlers: {
      POST: vigiada(ROTINA, async ({ request }) => {
        if (
          conferirSegredoDoPedido(request, "x-cron-secret", lerAmbiente("CRON_SECRET")) !== "ok"
        ) {
          return new Response(JSON.stringify({ error: "unauthorized" }), {
            status: 401,
            headers: { "Content-Type": "application/json" },
          });
        }

        const ip = getClientIp(request);
        const rl = await checkRateLimit(`review-requests:${ip}`, 10, 60);
        if (!rl.allowed) return tooManyRequests(rl.retryAfter);

        // o descarte não depende do orçamento dos envios (com fila cheia ele nunca teria vez) e o
        // orçamento só começa a contar depois dele
        const descarte = await descartarVencidos(Date.now());
        const inicio = Date.now();
        const prazo = inicio + ORCAMENTO_DA_EXECUCAO_MS;

        const leitura = await lerCandidatos(inicio);
        if (!leitura.ok) {
          logger.error("[review-requests] appointment query failed");
          return new Response(JSON.stringify({ ok: false, error: "appointment_query_failed" }), {
            status: 503,
            headers: { "Content-Type": "application/json" },
          });
        }

        if (leitura.noTeto) {
          logger.warn(
            "[review-requests] leitura no teto: o que está depois fica para a próxima execução",
          );
        }
        const contagem: Contagem = {
          sent: 0,
          skipped: 0,
          recoveryRequired: 0,
          replayed: 0,
          adiados: 0,
          falhas: 0,
        };
        const filas = [...leitura.porLoja.values()];
        const considered = filas.reduce((soma, fila) => soma + fila.length, 0);

        // as lojas andam ao mesmo tempo (uma não espera a outra); dentro de cada loja, um pedido
        // por vez com pausa entre os envios
        let proxima = 0;
        const trabalhadores = Array.from(
          { length: Math.min(LOJAS_AO_MESMO_TEMPO, filas.length) },
          async () => {
            while (proxima < filas.length) {
              const fila = filas[proxima++];
              await atenderLoja(fila, prazo, contagem);
            }
          },
        );
        await Promise.all(trabalhadores);

        return new Response(
          JSON.stringify({
            ok: contagem.recoveryRequired === 0 && !descarte.falhou,
            considered,
            sent: contagem.sent,
            skipped: contagem.skipped,
            replayed: contagem.replayed,
            recoveryRequired: contagem.recoveryRequired,
            adiados: contagem.adiados,
            falhas: contagem.falhas,
            lojasForaDoHorario: leitura.lojasForaDoHorario,
            leituraNoTeto: leitura.noTeto,
            descartados: descarte.total,
          }),
          {
            status: contagem.recoveryRequired || descarte.falhou ? 503 : 200,
            headers: { "Content-Type": "application/json" },
          },
        );
      }),
      GET: async () => new Response("method not allowed", { status: 405 }),
    },
  },
});
