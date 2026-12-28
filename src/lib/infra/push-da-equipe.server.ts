import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { formatDateTimeLocal } from "@/lib/comum/datetime";
import { logger } from "@/lib/infra/logger";
import type { PushPayload } from "@/lib/infra/push.server";
import { corpoDoPush, TITULO_DO_PUSH_DA_EQUIPE as TITULO } from "@/lib/infra/titulos-de-push";
import { linkParaATelaDaLoja, telaDoHorario } from "@/lib/loja/link-para-a-tela";
import { OutboxEstacionarError } from "@/lib/realtime/adiar-entrega.server";

/*
 * O aviso de agendamento da EQUIPE. Gestão e recepção recebem todos; o profissional, só os dele.
 * O vínculo é conferido aqui, na hora do envio, e quem fez a mudança não recebe o próprio aviso.
 */

export type AvisoDaEquipe = { userId: string; payload: PushPayload };

/** O horário como estava numa versão: o que o gatilho grava em cada evento. */
type Estado = {
  professional_id?: string | null;
  service_id?: string | null;
  client_id?: string | null;
  starts_at?: string | null;
  ends_at?: string | null;
  status?: string | null;
};
/** O horário como está agora, já conferido como deste estabelecimento. */
export type AgendamentoDoAviso = Estado & {
  id: string;
  created_at: string;
  payment_hold_until: string | null;
  agendado_por: string | null;
  cancellation_reason: string | null;
};
/** A linha do histórico que diz quem fez: só vale a que descreve esta mesma mudança. */
type Marca = "status" | "horario" | "recorrencia";
type Fato = { gestao: string; profissional: string; marca?: Marca; saiuDe?: Estado };

const PAPEIS_QUE_RECEBEM_TODOS = new Set(["owner", "admin", "manager", "reception"]);
const DO_AGENDAMENTO = [
  "APPOINTMENT_CREATED",
  "APPOINTMENT_UPDATED",
  "APPOINTMENT_STATUS_CHANGED",
] as const;
const MINUTO = 60_000;
/** A cobrança da reserva do site é criada logo depois do agendamento; a de um link, bem depois. */
const COBRANCA_DA_RESERVA_MS = 5 * MINUTO;
const FOLGA_DA_VARREDURA_MS = 60 * MINUTO;

const mesmoInstante = (a?: string | null, b?: string | null) =>
  Date.parse(a ?? "") === Date.parse(b ?? "");
const valendo = (e: Estado) => e.status === "pending" || e.status === "confirmed";
const paraTodos = (titulo: string, marca?: Marca): Fato => ({
  gestao: titulo,
  profissional: titulo,
  marca,
});

function ler<T>(r: { data: T; error: unknown }, oQue: string): T {
  // nada saiu ainda: a fila pode tentar de novo
  if (r.error) throw new Error(`push_equipe_${oQue}_read_failed`);
  return r.data;
}

/**
 * O que contar à equipe, pela diferença entre esta versão e a anterior. `naoContada`: reserva do
 * site que ainda espera o pagamento; a equipe só fica sabendo dela quando confirma.
 */
function oQueMudou(
  tipo: string,
  depois: Estado,
  antes: Estado | null,
  naoContada: boolean,
): Fato | null {
  if (tipo === "APPOINTMENT_STATUS_CHANGED") {
    if (depois.status === "canceled")
      return naoContada ? null : paraTodos(TITULO.cancelled, "status");
    const passouAValer = naoContada || antes?.status === "canceled";
    return passouAValer && valendo(depois) ? paraTodos(TITULO.created, "status") : null;
  }
  if (!valendo(depois) || naoContada) return null;
  if (tipo === "APPOINTMENT_CREATED") return paraTodos(TITULO.created);
  if (!antes) return null;
  const mudouAHora =
    !mesmoInstante(antes.starts_at, depois.starts_at) ||
    !mesmoInstante(antes.ends_at, depois.ends_at);
  if (antes.professional_id !== depois.professional_id)
    return {
      gestao: mudouAHora ? TITULO.rescheduled : TITULO.transferred,
      profissional: TITULO.created,
      marca: "horario",
      saiuDe: antes,
    };
  // preço, observação, serviço ou ficha: não avisa (juntar duas fichas mudaria vários de uma vez)
  return mudouAHora ? paraTodos(TITULO.rescheduled, "horario") : null;
}

/** Quem fez esta mudança. Sem certeza, ninguém: todos recebem. */
async function quemFez(
  onde: { lojaId: string; agendamentoId: string },
  marca: Marca,
  depois: Estado,
  gravadoEm: string,
): Promise<string | null> {
  // o histórico é gravado na mesma transação do evento, um instante depois
  const linhas = ler(
    await supabaseAdmin
      .from("appointment_status_history")
      .select("feito_por, para, detalhes")
      .eq("appointment_id", onde.agendamentoId)
      .eq("shop_id", onde.lojaId)
      .eq("evento", marca)
      .gte("criado_em", gravadoEm)
      .lt("criado_em", new Date(Date.parse(gravadoEm) + MINUTO).toISOString())
      .order("criado_em"),
    "history",
  );
  const desta = (linhas ?? []).find((h) => {
    if (marca === "recorrencia") return true;
    if (marca === "status") return h.para === depois.status;
    const para = (h.detalhes as { para?: Estado } | null)?.para;
    return (
      mesmoInstante(para?.starts_at, depois.starts_at) &&
      mesmoInstante(para?.ends_at, depois.ends_at) &&
      (!para?.professional_id || para.professional_id === depois.professional_id)
    );
  });
  return desta?.feito_por ?? null;
}

/** Este horário nasceu como reserva do site à espera do pagamento? */
async function nasceuEsperandoPagar(
  onde: { lojaId: string; agendamentoId: string },
  agendamento: AgendamentoDoAviso,
): Promise<boolean> {
  const cobrancas = ler(
    await supabaseAdmin
      .from("customer_payments")
      .select("created_at")
      .eq("appointment_id", onde.agendamentoId)
      .eq("shop_id", onde.lojaId)
      .like("idempotency_key", "agendamento:%")
      .order("created_at")
      .limit(1),
    "payment",
  );
  const primeira = cobrancas?.[0];
  if (primeira)
    return (
      Date.parse(primeira.created_at) <= Date.parse(agendamento.created_at) + COBRANCA_DA_RESERVA_MS
    );
  if (agendamento.cancellation_reason === "pagamento_online_nao_concluido") return true;
  // reservado e ainda sem cobrança: ou ela está sendo criada, ou o banco vai soltar a reserva ou
  // cancelar o horário. Espera o desfecho, com folga para a varredura, mas não para sempre
  const reservadoAte = Date.parse(agendamento.payment_hold_until ?? "");
  if (agendamento.status === "pending" && Date.now() < reservadoAte + FOLGA_DA_VARREDURA_MS)
    throw new OutboxEstacionarError("push_reserva_sem_cobranca_ainda", MINUTO);
  return false;
}

/** As contas da equipe hoje, com o papel; quem saiu não está aqui. */
async function equipeDeHoje(lojaId: string) {
  const [loja, membros] = await Promise.all([
    supabaseAdmin.from("shops").select("owner_id, timezone").eq("id", lojaId).maybeSingle(),
    supabaseAdmin.from("shop_members").select("user_id, role").eq("shop_id", lojaId),
  ]);
  const aLoja = ler(loja, "shop");
  if (!aLoja) throw new Error("push_equipe_shop_read_failed");
  const vinculados = new Set<string>();
  const todos = new Set<string>();
  for (const m of [
    ...(ler(membros, "members") ?? []),
    { user_id: aLoja.owner_id, role: "owner" },
  ]) {
    if (!m.user_id) continue;
    vinculados.add(m.user_id);
    if (PAPEIS_QUE_RECEBEM_TODOS.has(m.role)) todos.add(m.user_id);
  }
  return { fuso: aLoja.timezone, vinculados, todos };
}

/** A conta de cada ficha de profissional, só das que ainda têm vínculo. */
async function contasDosProfissionais(
  lojaId: string,
  fichas: Array<string | null | undefined>,
  vinculados: Set<string>,
): Promise<Map<string, string>> {
  const ids = [...new Set(fichas.filter((f): f is string => !!f))];
  if (ids.length === 0) return new Map();
  const linhas = ler(
    await supabaseAdmin
      .from("professionals")
      .select("id, user_id")
      .eq("shop_id", lojaId)
      .in("id", ids),
    "professional",
  );
  return new Map(
    (linhas ?? []).flatMap((p) =>
      p.user_id && vinculados.has(p.user_id) ? [[p.id, p.user_id] as const] : [],
    ),
  );
}

/** Quem desligou "agendamentos" em Preferências pessoais. */
async function quemDesligou(contas: string[]): Promise<Set<string>> {
  if (contas.length === 0) return new Set();
  const perfis = ler(
    await supabaseAdmin.from("profiles").select("id, notification_preferences").in("id", contas),
    "preferences",
  );
  return new Set(
    (perfis ?? [])
      .filter(
        (p) =>
          (p.notification_preferences as { notifyAppointment?: unknown } | null)
            ?.notifyAppointment === false,
      )
      .map((p) => p.id),
  );
}

/** Monta o texto: cliente, serviço e a hora do estabelecimento; o link abre o horário na agenda. */
async function escrever(
  onde: { lojaId: string; agendamentoId: string },
  estado: Estado,
  fuso: string,
) {
  const nome = (tabela: "clients" | "services", id?: string | null) =>
    id
      ? supabaseAdmin
          .from(tabela)
          .select("name")
          .eq("id", id)
          .eq("shop_id", onde.lojaId)
          .maybeSingle()
          // sem o nome, o aviso sai só com a hora
          .then((r) => r.data?.name)
      : undefined;
  const [cliente, servico] = await Promise.all([
    nome("clients", estado.client_id),
    nome("services", estado.service_id),
  ]);
  return (titulo: string, inicio = estado.starts_at): PushPayload => ({
    title: titulo,
    body: corpoDoPush([cliente, servico, inicio ? formatDateTimeLocal(inicio, fuso) : null]),
    tag: `appt-${onde.agendamentoId}`,
    url: linkParaATelaDaLoja(
      onde.lojaId,
      inicio ? telaDoHorario(onde.agendamentoId, inicio) : "agenda",
    ),
    data: { appointment_id: onde.agendamentoId },
  });
}

export async function avisosDaEquipe(
  evento: { id: string; tipo: string; lojaId: string; agendamentoId: string },
  agendamento: AgendamentoDoAviso,
): Promise<AvisoDaEquipe[]> {
  const { tipo, lojaId, agendamentoId } = evento;
  const serie = tipo === "APPOINTMENT_SERIES_CREATED";
  if (!serie && !DO_AGENDAMENTO.some((t) => t === tipo)) return [];

  const registro = ler(
    await supabaseAdmin
      .from("domain_events")
      .select("version, payload, created_at")
      .eq("id", evento.id)
      .eq("tenant_id", lojaId)
      .eq("aggregate_id", agendamentoId)
      .maybeSingle(),
    "event",
  );
  if (!registro) return [];

  // o evento da série não traz o horário: vale o do atendimento de origem
  const depois = serie ? agendamento : (registro.payload as Estado);
  let fato: Fato | null;
  if (serie) fato = paraTodos(TITULO.series, "recorrencia");
  else {
    // a versão imediatamente anterior a ESTA, e não a mais recente: a fila pode estar atrasada
    const anterior = ler(
      await supabaseAdmin
        .from("domain_events")
        .select("payload")
        .eq("tenant_id", lojaId)
        .eq("aggregate_id", agendamentoId)
        .in("event_type", [...DO_AGENDAMENTO])
        .lt("version", registro.version)
        .order("version", { ascending: false })
        .limit(1)
        .maybeSingle(),
      "previous_event",
    );
    const antes = (anterior?.payload ?? null) as Estado | null;
    const eraPendente = (antes ?? depois).status === "pending";
    fato = oQueMudou(
      tipo,
      depois,
      antes,
      eraPendente && (await nasceuEsperandoPagar(evento, agendamento)),
    );
  }
  if (!fato) return [];

  const { fuso, vinculados, todos } = await equipeDeHoje(lojaId);
  const contas = await contasDosProfissionais(
    lojaId,
    [depois.professional_id, fato.saiuDe?.professional_id],
    vinculados,
  );
  const escreve = await escrever(evento, depois, fuso);
  const avisos = new Map<string, PushPayload>();
  for (const conta of todos) avisos.set(conta, escreve(fato.gestao));
  // o que aconteceu com a agenda da própria pessoa vale mais que o aviso geral
  const perdeu = contas.get(fato.saiuDe?.professional_id ?? "");
  if (perdeu) avisos.set(perdeu, escreve(TITULO.transferred, fato.saiuDe?.starts_at));
  const atende = contas.get(depois.professional_id ?? "");
  if (atende) avisos.set(atende, escreve(fato.profissional));

  const autor =
    tipo === "APPOINTMENT_CREATED"
      ? agendamento.agendado_por
      : fato.marca && (await quemFez(evento, fato.marca, depois, registro.created_at));
  if (autor) avisos.delete(autor);
  for (const conta of await quemDesligou([...avisos.keys()])) avisos.delete(conta);
  return [...avisos].map(([userId, payload]) => ({ userId, payload }));
}

/**
 * A chegada, só para o profissional do horário. Não passa pela fila (o banco não grava evento de
 * chegada), e uma falha daqui nunca chega a quem registrou: a chegada já está gravada.
 */
export async function avisarChegadaDoCliente(chegada: {
  lojaId: string;
  agendamentoId: string;
  autor: string | null;
}): Promise<void> {
  const { lojaId, agendamentoId, autor } = chegada;
  try {
    const horario = ler(
      await supabaseAdmin
        .from("appointments")
        .select("professional_id, service_id, client_id, starts_at")
        .eq("id", agendamentoId)
        .eq("shop_id", lojaId)
        .maybeSingle(),
      "appointment",
    );
    if (!horario) return;
    const { fuso, vinculados } = await equipeDeHoje(lojaId);
    const [conta] = (
      await contasDosProfissionais(lojaId, [horario.professional_id], vinculados)
    ).values();
    if (!conta || conta === autor || (await quemDesligou([conta])).has(conta)) return;
    const escreve = await escrever(chegada, horario, fuso);
    const { sendPushToUser } = await import("@/lib/infra/push.server");
    await sendPushToUser(conta, escreve(TITULO.arrived), lojaId);
  } catch (erro) {
    logger.warn("[push] aviso de chegada não saiu", {
      motivo: erro instanceof Error ? erro.message : "erro",
    });
  }
}
