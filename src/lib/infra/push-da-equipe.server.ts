import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { formatDateTimeLocal } from "@/lib/comum/datetime";
import { logger } from "@/lib/infra/logger";
import { resumoDoErro } from "@/lib/infra/resumo-do-erro";
import type { PushPayload } from "@/lib/infra/push.server";
import { corpoDoPush, TITULO_DO_PUSH_DA_EQUIPE as TITULO } from "@/lib/infra/titulos-de-push";
import { textoDoRamo } from "@/lib/loja/ramos";
import { linkParaATelaDaLoja, telaDoHorario } from "@/lib/loja/link-para-a-tela";

/*
 * O aviso de agendamento da EQUIPE. Gestão e recepção recebem todos; o profissional, só os dele.
 * O vínculo é conferido aqui, na hora do envio, e quem fez a mudança não recebe o próprio aviso.
 */

/** `aguardam`: a equipe só pode ser avisada depois da versão anterior; estas contas esperam a vez. */
type AvisosDaEquipe = { avisos: Map<string, PushPayload>; aguardam?: Set<string> };
/** O que este evento conta à equipe, decidido no banco (brizu_anunciar_horario). */
type Anuncio = "agora" | "ja" | "calado" | "espera";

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
  agendado_por: string | null;
};
type Fato = { gestao: string; profissional: string; saiuDe?: Estado };

const PAPEIS_QUE_RECEBEM_TODOS = new Set(["owner", "admin", "manager", "reception"]);
const DO_AGENDAMENTO = [
  "APPOINTMENT_CREATED",
  "APPOINTMENT_UPDATED",
  "APPOINTMENT_STATUS_CHANGED",
] as const;

const mesmoInstante = (a?: string | null, b?: string | null) =>
  Date.parse(a ?? "") === Date.parse(b ?? "");
const valendo = (e: Estado) => e.status === "pending" || e.status === "confirmed";
const paraTodos = (titulo: string): Fato => ({ gestao: titulo, profissional: titulo });

function ler<T>(r: { data: T; error: unknown }, oQue: string): T {
  // nada saiu ainda: a fila pode tentar de novo
  if (r.error) throw new Error(`push_equipe_${oQue}_read_failed`);
  return r.data;
}

/** O que contar à equipe sobre um horário que ela já conhece, pela diferença com a versão anterior. */
function oQueMudou(tipo: string, depois: Estado, antes: Estado | null): Fato | null {
  if (tipo === "APPOINTMENT_STATUS_CHANGED") {
    if (depois.status === "canceled") return paraTodos(TITULO.cancelled);
    return antes?.status === "canceled" && valendo(depois) ? paraTodos(TITULO.created) : null;
  }
  // o "criado" que chega depois de outro evento já ter anunciado o horário não tem o que contar
  if (tipo === "APPOINTMENT_CREATED" || !valendo(depois) || !antes) return null;
  const mudouOComeco = !mesmoInstante(antes.starts_at, depois.starts_at);
  if (antes.professional_id !== depois.professional_id)
    return {
      gestao: mudouOComeco ? TITULO.rescheduled : TITULO.transferred,
      profissional: TITULO.created,
      saiuDe: antes,
    };
  if (mudouOComeco) return paraTodos(TITULO.rescheduled);
  // o serviço trocado leva outro tempo: a agenda muda, mas ninguém remarcou. Preço, observação, ficha ou serviço de mesma
  // duração: não avisa (juntar duas fichas mudaria vários de uma vez)
  return mesmoInstante(antes.ends_at, depois.ends_at) ? null : paraTodos(TITULO.service);
}

/** As contas da equipe hoje, com o papel; quem saiu não está aqui. */
async function equipeDeHoje(lojaId: string) {
  const [loja, membros] = await Promise.all([
    supabaseAdmin.from("shops").select("owner_id, timezone, ramos").eq("id", lojaId).maybeSingle(),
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
  return { fuso: aLoja.timezone, doRamo: textoDoRamo(aLoja.ramos), vinculados, todos };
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
): Promise<AvisosDaEquipe> {
  const avisos = new Map<string, PushPayload>();
  const { tipo, lojaId, agendamentoId } = evento;
  const serie = tipo === "APPOINTMENT_SERIES_CREATED";
  if (!serie && !DO_AGENDAMENTO.some((t) => t === tipo)) return { avisos };

  const registro = ler(
    await supabaseAdmin
      .from("domain_events")
      .select("version, payload, autor")
      .eq("id", evento.id)
      .eq("tenant_id", lojaId)
      .eq("aggregate_id", agendamentoId)
      .maybeSingle(),
    "event",
  );
  if (!registro) return { avisos };

  // o evento da série não traz o horário: vale o do atendimento de origem
  const depois = serie ? agendamento : (registro.payload as Estado);
  const anuncio: Anuncio = serie
    ? "ja"
    : (ler(
        await supabaseAdmin.rpc("brizu_anunciar_horario", { _evento: evento.id }),
        "anuncio",
      ) as Anuncio);
  let fato: Fato | null = null;
  if (serie) fato = paraTodos(TITULO.series);
  else if (anuncio === "agora") fato = paraTodos(TITULO.created);
  else if (anuncio === "ja") {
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
    fato = oQueMudou(tipo, depois, (anterior?.payload ?? null) as Estado | null);
  }
  if (!fato && anuncio !== "espera") return { avisos };

  const { fuso, vinculados, todos } = await equipeDeHoje(lojaId);
  const contas = await contasDosProfissionais(
    lojaId,
    [depois.professional_id, fato?.saiuDe?.professional_id],
    vinculados,
  );
  if (!fato) return { avisos, aguardam: new Set([...todos, ...contas.values()]) };
  const escreve = await escrever(evento, depois, fuso);
  for (const conta of todos) avisos.set(conta, escreve(fato.gestao));
  // o que aconteceu com a agenda da própria pessoa vale mais que o aviso geral
  const perdeu = contas.get(fato.saiuDe?.professional_id ?? "");
  if (perdeu) avisos.set(perdeu, escreve(TITULO.transferred, fato.saiuDe?.starts_at));
  const atende = contas.get(depois.professional_id ?? "");
  if (atende) avisos.set(atende, escreve(fato.profissional));

  // quem agendou para si, com a própria conta, recebe o texto de cliente
  const autor =
    registro.autor ?? (tipo === "APPOINTMENT_CREATED" ? agendamento.agendado_por : null);
  if (autor) avisos.delete(autor);
  for (const conta of await quemDesligou([...avisos.keys()])) avisos.delete(conta);
  return { avisos };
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
    const { fuso, doRamo, vinculados } = await equipeDeHoje(lojaId);
    const [conta] = (
      await contasDosProfissionais(lojaId, [horario.professional_id], vinculados)
    ).values();
    if (!conta || conta === autor || (await quemDesligou([conta])).has(conta)) return;
    const escreve = await escrever(chegada, horario, fuso);
    const { sendPushToUser } = await import("@/lib/infra/push.server");
    await sendPushToUser(conta, escreve(doRamo(TITULO.arrived)), lojaId);
  } catch (erro) {
    logger.warn("[push] aviso de chegada não saiu", {
      motivo: resumoDoErro(erro),
    });
  }
}
