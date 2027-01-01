/**
 * Agendar, cancelar e remarcar pela Sofia com confirmação por BOTÃO (migração
 * 20261124001990; a mesma mecânica do envio de WhatsApp, 20261124001930).
 *
 * O modelo nunca executa. As ferramentas book_appointment, cancel_appointment e
 * reschedule_appointment só geram a PRÉVIA: `prepararAgendar` /
 * `prepararCancelar` / `prepararRemarcar` normalizam o pedido no servidor (no
 * agendar e no remarcar, preço e duração do serviço CADASTRADO da loja: o fim é
 * o início + a duração; nunca o que o modelo mandou) e `emitir` grava a prévia
 * no banco, que devolve um nonce aleatório de 10 minutos. A tela mostra o resumo
 * com "Confirmar" e "Cancelar"; o clique manda só o nonce (e a loja e a conversa
 * abertas) às funções de servidor (`sofia-acao-agenda.functions.ts`).
 * `executarAcaoSofia` consome o nonce no banco (compara-e-troca, uso único;
 * confere loja, pessoa, conversa, prazo, contexto ainda válido e o hash do
 * pedido gravado) e só então executa o pedido GRAVADO pelas funções de agenda:
 *  - agendar, equipe (dona/gerência/recepção): book_appointment_admin_authorized
 *    com o ator = a pessoa da SESSÃO (service_role; a função confere o escopo);
 *  - agendar, cliente: book_appointment_customer com o token da própria pessoa
 *    (o banco confere o vínculo) e a chave de idempotência do nonce;
 *  - cancelar e remarcar: cancel_appointment / reschedule_appointment com o
 *    token da própria pessoa (o banco confere quem pode).
 * Nonce reusado, vencido, de outra pessoa ou conversa, ou com pedido trocado:
 * nada é executado. Um "sim" no histórico não executa nada.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { pagoComSaldo } from "@/lib/financeiro/pago-no-cancelamento.server";
import { lerValorDoServico } from "@/lib/agenda/valor-do-servico.server";
import { logger } from "@/lib/infra/logger";

type RpcSolto = (
  fn: string,
  args: Record<string, unknown>,
) => PromiseLike<{ data: unknown; error: { message: string; code?: string } | null }>;
const rpcAdmin = (fn: string, args: Record<string, unknown>) =>
  (supabaseAdmin.rpc as unknown as RpcSolto).call(supabaseAdmin, fn, args);

const primeira = <T>(data: unknown): T | null =>
  ((Array.isArray(data) ? data[0] : data) as T | null | undefined) ?? null;

type ContextoAcao = "owner" | "reception" | "customer";
export type AcaoAgenda = "agendar" | "cancelar" | "remarcar";
export type Escopo = { shopId: string; userId: string; threadId: string };

type PedidoAgendar = {
  professional_id: string;
  service_id: string;
  client_id: string;
  starts_at: string;
  ends_at: string;
  price: number;
  notes: string | null;
};
type PedidoCancelar = { appointment_id: string; reason: string | null };
type PedidoRemarcar = {
  appointment_id: string;
  professional_id: string;
  starts_at: string;
  /** o atendimento como estava na prévia: o clique só move se ainda estiver assim */
  esperado: EstadoAtendimento;
};
type EstadoAtendimento = {
  professional_id: string;
  starts_at: string;
  ends_at: string;
  status: string;
};

/** Recusa da preparação: vira o erro devolvido ao modelo (nada é gravado). */
export class PreviaRecusada extends Error {
  constructor(readonly motivo: string) {
    super(motivo);
    this.name = "PreviaRecusada";
  }
}

/** ISO canônico (UTC) de um instante válido, ou null. */
function instante(iso: string): string | null {
  const t = Date.parse(iso);
  return Number.isFinite(t) ? new Date(t).toISOString() : null;
}

async function servicoDaLoja(shopId: string, serviceId: string, professionalId: string) {
  const lido = await lerValorDoServico({ shopId, serviceId, professionalId });
  if (!lido.ok) throw new PreviaRecusada("internal_error");
  if (!lido.valor?.duration_minutes) throw new PreviaRecusada("service_not_found");
  return lido.valor;
}

/** Agendar: preço e duração cadastrados (os do profissional, quando ele tem os próprios); fim = início + duração. */
export async function prepararAgendar(
  escopo: Escopo,
  contexto: ContextoAcao,
  entrada: {
    professional_id: string;
    service_id: string;
    starts_at: string;
    client_id?: string | null;
    notes?: string | null;
  },
  clienteDaConta: string | null,
): Promise<{ pedido: PedidoAgendar; resumo: Record<string, unknown> }> {
  const inicio = instante(entrada.starts_at);
  if (!inicio) throw new PreviaRecusada("invalid_date");
  // cliente: na equipe, o escolhido; para o cliente, sempre a própria conta
  const clientId = contexto === "customer" ? clienteDaConta : (entrada.client_id ?? null);
  if (!clientId) throw new PreviaRecusada("client_not_found");
  const svc = await servicoDaLoja(escopo.shopId, entrada.service_id, entrada.professional_id);
  const fim = new Date(Date.parse(inicio) + svc.duration_minutes * 60000).toISOString();
  const [{ data: prof }, { data: cli }] = await Promise.all([
    supabaseAdmin
      .from("professionals")
      .select("name")
      .eq("id", entrada.professional_id)
      .eq("shop_id", escopo.shopId)
      .maybeSingle(),
    supabaseAdmin
      .from("clients")
      .select("name")
      .eq("id", clientId)
      .eq("shop_id", escopo.shopId)
      .maybeSingle(),
  ]);
  if (!prof) throw new PreviaRecusada("professional_required");
  if (!cli) throw new PreviaRecusada("client_not_found");
  const pedido: PedidoAgendar = {
    professional_id: entrada.professional_id,
    service_id: entrada.service_id,
    client_id: clientId,
    starts_at: inicio,
    ends_at: fim,
    price: svc.price,
    notes: entrada.notes?.trim() ? entrada.notes.trim().slice(0, 500) : null,
  };
  return {
    pedido,
    resumo: {
      servico: svc.name ?? null,
      profissional: (prof as { name: string | null }).name ?? null,
      cliente: (cli as { name: string | null }).name ?? null,
      inicio,
      fim,
      preco: pedido.price,
    },
  };
}

async function atendimentoDaLoja(
  escopo: Escopo,
  contexto: ContextoAcao,
  appointmentId: string,
  clienteDaConta: string | null,
) {
  const { data, error } = await supabaseAdmin
    .from("appointments")
    .select(
      "id, client_id, service_id, professional_id, starts_at, ends_at, status, services(name), professionals(name), clients(name)",
    )
    .eq("id", appointmentId)
    .eq("shop_id", escopo.shopId)
    .maybeSingle();
  if (error) throw new PreviaRecusada("internal_error");
  const a = data as {
    id: string;
    client_id: string | null;
    service_id: string | null;
    professional_id: string | null;
    starts_at: string;
    ends_at: string;
    status: string;
    services: { name: string | null } | null;
    professionals: { name: string | null } | null;
    clients: { name: string | null } | null;
  } | null;
  // o cliente só vê/age nos próprios atendimentos (o banco confere de novo ao executar)
  if (!a || (contexto === "customer" && (!clienteDaConta || a.client_id !== clienteDaConta))) {
    throw new PreviaRecusada("appointment_not_found");
  }
  return a;
}

export async function prepararCancelar(
  escopo: Escopo,
  contexto: ContextoAcao,
  entrada: { appointment_id: string; reason?: string | null },
  clienteDaConta: string | null,
): Promise<{ pedido: PedidoCancelar; resumo: Record<string, unknown> }> {
  const a = await atendimentoDaLoja(escopo, contexto, entrada.appointment_id, clienteDaConta);
  // só a equipe cancela pela Sofia (o cliente cancela na área dele): o cartão da prévia diz
  // o valor pago online. A visão do modelo não leva estes campos (sofia-chat-visao-do-modelo)
  let pago: { pago_centavos?: number; pago_indisponivel?: true } = {};
  if (contexto !== "customer") {
    try {
      const comSaldo = await pagoComSaldo(supabaseAdmin, escopo.shopId, a.id);
      if (comSaldo) pago = { pago_centavos: comSaldo.saldoCentavos };
    } catch (e) {
      logger.error("[sofia] não conferiu o pagamento online antes de cancelar", e);
      pago = { pago_indisponivel: true };
    }
  }
  return {
    pedido: {
      appointment_id: a.id,
      reason: entrada.reason?.trim() ? entrada.reason.trim().slice(0, 300) : null,
    },
    resumo: {
      servico: a.services?.name ?? null,
      profissional: a.professionals?.name ?? null,
      cliente: a.clients?.name ?? null,
      inicio: a.starts_at,
      situacao: a.status,
      ...pago,
    },
  };
}

/** O que a prévia de remarcar mostrou do atendimento (instantes em ISO canônico). */
function estadoDoAtendimento(a: {
  professional_id: string | null;
  starts_at: string;
  ends_at: string;
  status: string;
}): EstadoAtendimento {
  return {
    professional_id: a.professional_id ?? "",
    starts_at: instante(a.starts_at) ?? a.starts_at,
    ends_at: instante(a.ends_at) ?? a.ends_at,
    status: a.status,
  };
}

/** Remarcar: a duração é a do serviço do atendimento; fim = novo início + duração. */
export async function prepararRemarcar(
  escopo: Escopo,
  contexto: ContextoAcao,
  entrada: { appointment_id: string; starts_at: string },
  clienteDaConta: string | null,
): Promise<{ pedido: PedidoRemarcar; resumo: Record<string, unknown> }> {
  // cliente: reschedule_appointment_authorized (002000, política do cliente);
  // equipe: brizu_mover_atendimento (001940)
  const inicio = instante(entrada.starts_at);
  if (!inicio) throw new PreviaRecusada("invalid_date");
  const a = await atendimentoDaLoja(escopo, contexto, entrada.appointment_id, clienteDaConta);
  if (!a.professional_id) throw new PreviaRecusada("appointment_not_found");
  // o banco mantém a duração do atendimento; aqui só para o resumo
  const minutos = Math.round((Date.parse(a.ends_at) - Date.parse(a.starts_at)) / 60000);
  const fim =
    Number.isFinite(minutos) && minutos > 0
      ? new Date(Date.parse(inicio) + minutos * 60000).toISOString()
      : null;
  return {
    pedido: {
      appointment_id: a.id,
      professional_id: a.professional_id,
      starts_at: inicio,
      esperado: estadoDoAtendimento(a),
    },
    resumo: {
      servico: a.services?.name ?? null,
      profissional: a.professionals?.name ?? null,
      cliente: a.clients?.name ?? null,
      de: a.starts_at,
      para: inicio,
      fim,
    },
  };
}

export type Previa = { nonce: string; venceEm: string };

/** Grava a prévia e devolve o nonce do botão "Confirmar". */
export async function emitirConfirmacaoAcao(
  escopo: Escopo,
  contexto: ContextoAcao,
  acao: AcaoAgenda,
  pedido: PedidoAgendar | PedidoCancelar | PedidoRemarcar,
): Promise<Previa> {
  const { data, error } = await rpcAdmin("brizu_sofia_emitir_confirmacao_acao", {
    _shop_id: escopo.shopId,
    _user_id: escopo.userId,
    _thread_id: escopo.threadId,
    _contexto: contexto,
    _acao: acao,
    _pedido: pedido,
  });
  if (error) {
    for (const motivo of [
      "sofia_acao_sem_permissao",
      "sofia_acao_pedido_invalido",
      "sofia_acao_contexto_invalido",
    ]) {
      if (error.message.includes(motivo)) throw new PreviaRecusada(motivo);
    }
    throw new PreviaRecusada("sofia_acao_nao_emitida");
  }
  const r = primeira<{ nonce?: string; vence_em?: string }>(data);
  if (!r?.nonce || !r.vence_em) throw new PreviaRecusada("sofia_acao_nao_emitida");
  return { nonce: r.nonce, venceEm: r.vence_em };
}

export type ResultadoAcao =
  | {
      status: "done";
      acao: AcaoAgenda;
      ok: boolean;
      error: string | null;
      appointment_id?: string | null;
      /** o clique repetido mostra o desfecho já gravado (nada foi refeito) */
      repetido?: boolean;
      /** a ação aconteceu mas o desfecho não foi gravado: não pedir de novo */
      registro_falhou?: boolean;
    }
  | { status: "not_done"; motivo: string }
  | { status: "error"; motivo: string };

type Linha = { ok?: boolean; error?: string | null; appointment_id?: string | null };
type Desfecho = { ok: boolean; error: string | null; appointment_id?: string | null };

/** Pausa entre as tentativas de gravar o desfecho (exportada para os testes). */
export const ESPERA_REGISTRO_MS = [200, 800];

/**
 * Grava o desfecho (uma vez): o clique repetido mostra o resultado real. A
 * gravação é parte do uso único: tenta 3 vezes (a função grava só uma vez, então
 * repetir é seguro). Sem gravar, devolve false e quem clicou é avisado de que a
 * ação FOI feita e não deve ser pedida de novo (o nonce nunca reexecuta).
 */
async function registrarResultado(escopo: Escopo, nonce: string, d: Desfecho): Promise<boolean> {
  for (let tentativa = 0; ; tentativa++) {
    try {
      const { error } = await rpcAdmin("brizu_sofia_registrar_resultado_acao", {
        _nonce: nonce,
        _shop_id: escopo.shopId,
        _user_id: escopo.userId,
        _thread_id: escopo.threadId,
        _resultado: { ok: d.ok, error: d.error, appointment_id: d.appointment_id ?? null },
      });
      if (!error) return true;
    } catch {
      /* tenta de novo */
    }
    if (tentativa >= ESPERA_REGISTRO_MS.length) break;
    await new Promise((ok) => setTimeout(ok, ESPERA_REGISTRO_MS[tentativa]));
  }
  logger.error("[sofia/acao] resultado não gravado depois de 3 tentativas", undefined, {
    nonce,
    shopId: escopo.shopId,
    ok: d.ok,
  });
  return false;
}

/** Códigos de brizu_mover_atendimento no vocabulário da Sofia. */
const CODIGO_MOVER: Record<string, string> = {
  HORARIO_OCUPADO: "slot_taken",
  HORARIO_RESERVADO_PAGAMENTO: "horario_reservado_pagamento",
  // a Sofia nunca marca por cima da agenda do Google (20261124002320)
  CONFLITO_GOOGLE: "conflito_google",
  // a Sofia nunca marca fora do expediente (20261124002370)
  FORA_DO_EXPEDIENTE: "fora_do_expediente",
  BLOQUEADO: "blocked",
  NAO_ENCONTRADO: "appointment_not_found",
  DATA_INVALIDA: "invalid_date",
  ESTADO_INVALIDO: "already_closed",
  LOJA_SOMENTE_LEITURA: "loja_somente_leitura",
  LIMITE_DO_MODO_DE_LEITURA: "prazo_maximo",
  PROFISSIONAL_INVALIDO: "professional_required",
  // o destino não faz o serviço do atendimento (20261124003025)
  PROFISSIONAL_NAO_ATENDE: "professional_service_mismatch",
  // ela não troca o profissional: só chega aqui se alguém trocou entre a prévia e o clique (20261124003443)
  VALOR_DIFERENTE: "try_again",
  OUTRA_PESSOA_MUDOU: "try_again",
  SEM_SESSAO: "not_authorized",
  DADOS_INVALIDOS: "invalid_date",
};

/**
 * Botão "Confirmar": consome o nonce (uso único) e executa o pedido gravado.
 * O desfecho definitivo fica gravado. Um nonce consumido NUNCA é executado de
 * novo: sem desfecho (processo caiu, resposta da agenda perdida), o clique
 * seguinte recebe em_andamento ou resultado_desconhecido e a tela pede para
 * conferir na Agenda e, se não aparecer, pedir à Sofia de novo.
 */
export async function executarAcaoSofia(
  escopo: Escopo,
  nonceRecebido: string,
  // cliente com o token da própria pessoa (o banco confere quem pode)
  supabaseDaPessoa: Pick<SupabaseClient, "rpc">,
): Promise<ResultadoAcao> {
  const nonce = nonceRecebido.toLowerCase();
  // a conversa é da pessoa e da loja? (antes de qualquer outra leitura: ninguém
  // descobre nada de uma loja alheia por aqui)
  const { data: conversa, error: erroConversa } = await supabaseAdmin
    .from("sofia_threads")
    .select("id")
    .eq("id", escopo.threadId)
    .eq("user_id", escopo.userId)
    .eq("shop_id", escopo.shopId)
    .maybeSingle();
  if (erroConversa) return { status: "error", motivo: "confirmacao_indisponivel" };
  if (!conversa) return { status: "not_done", motivo: "nao_encontrada" };
  // a Sofia (e a agenda por ela) é do plano pago: confere de novo no clique, ANTES de
  // consumir o nonce (sem plano, a prévia não se perde)
  const plano = await rpcAdmin("brizu_recurso_liberado", {
    _shop_id: escopo.shopId,
    _feature: "agenda",
  });
  if (plano.error) return { status: "error", motivo: "plano_indisponivel" };
  if (plano.data !== true) return { status: "not_done", motivo: "plano_sem_agenda" };
  const { data, error } = await rpcAdmin("brizu_sofia_consumir_confirmacao_acao", {
    _nonce: nonce,
    _shop_id: escopo.shopId,
    _user_id: escopo.userId,
    _thread_id: escopo.threadId,
  });
  // sem a confirmação consumida, nada é executado (falha fechada)
  if (error) return { status: "error", motivo: "confirmacao_indisponivel" };
  const r = primeira<{
    ok?: boolean;
    motivo?: string | null;
    contexto?: ContextoAcao | null;
    acao?: AcaoAgenda | null;
    pedido?: Record<string, unknown> | null;
    resultado?: Desfecho | null;
  }>(data);
  // já executada: mostra o desfecho gravado (nada é refeito)
  if (r?.ok === false && r.motivo === "ja_usada" && r.acao && r.resultado) {
    return {
      status: "done",
      acao: r.acao,
      ok: r.resultado.ok === true,
      error: r.resultado.ok === true ? null : (r.resultado.error ?? "internal_error"),
      appointment_id: r.resultado.appointment_id ?? null,
      repetido: true,
    };
  }
  if (!r || r.ok !== true || !r.acao || !r.contexto || !r.pedido) {
    return { status: "not_done", motivo: r?.motivo ?? "nao_encontrada" };
  }
  const acao = r.acao;
  const p = r.pedido;
  const terminar = async (d: Desfecho): Promise<ResultadoAcao> => {
    const gravado = await registrarResultado(escopo, nonce, d);
    if (d.ok) {
      // sincronização com a Agenda do Google: melhor esforço, nunca derruba a resposta
      try {
        const g = await import("@/lib/google/google-calendar.server");
        if (acao === "cancelar") {
          await g.deleteEventForAppointment(String(p.appointment_id), escopo.shopId);
        } else if (acao === "remarcar") {
          await g.upsertEventForAppointment(String(p.appointment_id), escopo.shopId);
        } else if (d.appointment_id) {
          await g.upsertEventForAppointment(d.appointment_id, escopo.shopId);
        }
      } catch {
        /* ignora */
      }
    }
    return {
      status: "done",
      acao,
      ok: d.ok,
      error: d.ok ? null : (d.error ?? "internal_error"),
      appointment_id: acao === "agendar" ? (d.appointment_id ?? null) : undefined,
      ...(gravado ? {} : { registro_falhou: true }),
    };
  };

  // depois do consumo, sem saber se a agenda mudou: grava o desfecho "incerto"
  // (o clique seguinte mostra o mesmo, nunca reexecuta) e a tela manda conferir
  // na Agenda antes de pedir de novo
  const incerto = async (): Promise<ResultadoAcao> => {
    await registrarResultado(escopo, nonce, { ok: false, error: "resultado_incerto" });
    return { status: "error", motivo: "resultado_incerto" };
  };

  // o cancelamento pelo cliente segue a política de cancelamento (renovação,
  // 002000) e não é feito por aqui: recusa mesmo que uma prévia assim exista
  if (acao === "cancelar" && r.contexto === "customer") {
    return terminar({ ok: false, error: "cancelamento_pelo_cliente_indisponivel" });
  }

  // agendar: o preço e a duração da prévia ainda são os do serviço cadastrado?
  // Se a loja mudou o serviço depois da prévia, nada é feito (prepare de novo)
  if (acao === "agendar") {
    const lido = await lerValorDoServico({
      shopId: escopo.shopId,
      serviceId: String(p.service_id),
      professionalId: String(p.professional_id),
    });
    // o nonce já foi consumido: falha aqui encerra a prévia (não é retentável)
    if (!lido.ok) return terminar({ ok: false, error: "conferencia_indisponivel" });
    const s = lido.valor;
    const duracao = (Date.parse(String(p.ends_at)) - Date.parse(String(p.starts_at))) / 60000;
    if (!s || s.price !== Number(p.price) || s.duration_minutes !== duracao) {
      return terminar({ ok: false, error: "servico_mudou" });
    }
  }

  // remarcar: o atendimento ainda está como a prévia mostrou? Se alguém mudou o
  // profissional, o horário, a duração ou a situação depois, nada é feito (uma
  // prévia velha não desfaz a mudança de outra pessoa)
  const esperado = p.esperado as EstadoAtendimento | undefined;
  if (acao === "remarcar") {
    const { data: atual, error: erroAtual } = await supabaseAdmin
      .from("appointments")
      .select("professional_id, starts_at, ends_at, status")
      .eq("id", String(p.appointment_id))
      .eq("shop_id", escopo.shopId)
      .maybeSingle();
    if (erroAtual) return terminar({ ok: false, error: "conferencia_indisponivel" });
    const igual =
      !!esperado &&
      !!atual &&
      JSON.stringify(estadoDoAtendimento(atual as EstadoAtendimento)) ===
        JSON.stringify(estadoDoAtendimento(esperado));
    if (!igual) return terminar({ ok: false, error: "pedido_desatualizado" });
  }

  const rpcPessoa = (fn: string, args: Record<string, unknown>) =>
    (supabaseDaPessoa.rpc as unknown as RpcSolto).call(supabaseDaPessoa, fn, args);
  let resp: { data: unknown; error: { message: string; code?: string } | null };
  try {
    if (acao === "agendar") {
      const comum = {
        _shop_id: escopo.shopId,
        _professional_id: p.professional_id,
        _service_id: p.service_id,
        _client_id: p.client_id,
        _starts_at: p.starts_at,
        _ends_at: p.ends_at,
        _notes: p.notes ?? undefined,
      };
      resp =
        r.contexto === "customer"
          ? await rpcPessoa("book_appointment_customer", {
              ...comum,
              _idempotency_key: `sofia-acao:${nonce}`,
            })
          : await rpcAdmin("book_appointment_admin_authorized", {
              // o ator é a pessoa da SESSÃO; a função confere o escopo dela na loja
              _actor_id: escopo.userId,
              ...comum,
              _price: p.price,
            });
    } else if (acao === "cancelar") {
      resp = await rpcPessoa("cancel_appointment", {
        _appointment_id: p.appointment_id,
        _reason: p.reason ?? undefined,
      });
    } else if (r.contexto === "customer") {
      // cliente: a função do cliente da migração 002000 (renovação), com o
      // token dele; o banco confere a posse, a política e mantém a duração
      resp = await rpcPessoa("reschedule_appointment_authorized", {
        _appointment_id: p.appointment_id,
        _starts_at: p.starts_at,
      });
    } else {
      // equipe: brizu_mover_atendimento (001940) com o token da pessoa; o banco
      // confere o operador da loja, a duração, choque e bloqueio
      resp = await rpcPessoa("brizu_mover_atendimento", {
        _appointment_id: p.appointment_id,
        _professional_id: p.professional_id,
        _starts_at: p.starts_at,
        // o que a prévia mostrou: se mudou depois da conferência acima, o banco recusa
        _profissional_visto: esperado?.professional_id,
        _inicio_visto: esperado?.starts_at,
      });
      if (!resp.error) {
        // jsonb {ok, code}; aceita também a forma de linha, como as demais
        const j = primeira<{ ok?: boolean; code?: string; primeira_data?: string }>(resp.data);
        if (!j || typeof j.ok !== "boolean") return incerto();
        return terminar({
          ok: j.ok,
          error: j.ok
            ? null
            : j.code === "INTERVALO_SESSOES"
              ? // como o cliente recebe do banco: a Sofia nunca confirma o aviso do pacote pela equipe
                `intervalo_sessoes:${j.primeira_data ?? ""}`
              : (CODIGO_MOVER[j.code ?? ""] ?? "internal_error"),
        });
      }
    }
  } catch (e) {
    // a resposta não chegou: grava "incerto" (o clique seguinte mostra o mesmo)
    logger.error("[sofia/acao] falha ao executar", e);
    return incerto();
  }
  if (resp.error) {
    if (resp.error.code === "42501" || resp.error.message === "not_authorized") {
      return terminar({ ok: false, error: "not_authorized" });
    }
    // impasse de travas (40P01): o banco desfez a transação inteira, então o
    // desfecho é certo (nada gravado); pedir de novo resolve (20261124002310)
    if (resp.error.code === "40P01") {
      return terminar({ ok: false, error: "try_again" });
    }
    // erro da agenda sem desfecho claro: grava "incerto"; nada se repete sozinho
    logger.error("[sofia/acao] a agenda respondeu erro", resp.error.message);
    return incerto();
  }
  const linha = primeira<Linha>(resp.data);
  if (!linha || typeof linha.ok !== "boolean") {
    return incerto();
  }
  return terminar({
    ok: linha.ok,
    error: linha.ok ? null : (linha.error ?? "internal_error"),
    appointment_id: acao === "agendar" ? (linha.appointment_id ?? null) : null,
  });
}

/** Botão "Cancelar": queima o nonce sem executar. */
export async function cancelarAcaoSofia(escopo: Escopo, nonce: string): Promise<boolean> {
  const { data, error } = await rpcAdmin("brizu_sofia_cancelar_confirmacao_acao", {
    _nonce: nonce.toLowerCase(),
    _shop_id: escopo.shopId,
    _user_id: escopo.userId,
    _thread_id: escopo.threadId,
  });
  if (error) throw new Error("sofia_acao_cancelamento_indisponivel");
  return data === true;
}
