import { logger } from "@/lib/infra/logger";
// Sprint 2 — Revenue Protection Engine
// Server functions for no-show charging, cancellation policy, and waiting list.
// Reuses existing infra: appointments, clients, services, shops,
// barber_no_show_events, barber_cancellation_policies, barber_waiting_list,
// and the DZ23 Connect WhatsApp hub (whatsapp-hub.server).

import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import {
  requireSupabaseAuth,
  requireSupabaseAuthOuSuporte,
} from "@/integrations/supabase/auth-middleware";
import type { TypedSupabase } from "@/lib/plataforma/platform-auth.server";

async function loadAdmin() {
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  return supabaseAdmin;
}

/**
 * De quais atendimentos da loja a pessoa trata a falta: a dona, a gestão e a recepção
 * (`is_shop_staff`), de todos; o profissional, só dos dele. Devolve `null` a quem não é
 * da loja. Conferir só `is_shop_member` deixava o profissional ver o nome dos clientes
 * dos colegas e registrar a falta deles (R64, V12).
 */
async function alcanceDasFaltas(
  sessao: Pick<TypedSupabase, "rpc">,
  admin: Awaited<ReturnType<typeof loadAdmin>>,
  shopId: string,
  userId: string,
): Promise<{ profissionais: string[] | "todos" } | null> {
  const quem = { _shop_id: shopId, _user_id: userId };
  const equipe = await sessao.rpc("is_shop_staff", quem);
  if (equipe.error) throw new Error("Não foi possível conferir o acesso.");
  if (equipe.data === true) return { profissionais: "todos" };
  const membro = await sessao.rpc("is_shop_member", quem);
  if (membro.error) throw new Error("Não foi possível conferir o acesso.");
  if (membro.data !== true) return null;
  const fichas = await admin
    .from("professionals")
    .select("id")
    .eq("shop_id", shopId)
    .eq("user_id", userId);
  if (fichas.error) throw new Error("Não foi possível conferir o acesso.");
  return { profissionais: (fichas.data ?? []).map((f) => f.id) };
}

const alcanca = (
  alcance: Awaited<ReturnType<typeof alcanceDasFaltas>>,
  professionalId: string,
): boolean =>
  alcance !== null &&
  (alcance.profissionais === "todos" || alcance.profissionais.includes(professionalId));

// ---------------- Cancellation Policy ----------------

/**
 * Valores iniciais de uma política que a loja ainda não salvou: os mesmos
 * DEFAULT da tabela `barber_cancellation_policies` (esquema inicial; `enabled`
 * nasce desligado desde a migração 20261124002710: nenhuma taxa vale sem a dona
 * escolher).
 * Sem linha salva, nada é cobrado (`recordNoShow` e `applyCancellationPolicy`
 * leem a ausência como "sem política"); a tela mostra estes números só como
 * ponto de partida.
 */
export const POLITICA_INICIAL = {
  free_window_hours: 24,
  partial_window_hours: 2,
  partial_percent: 50,
  no_show_percent: 100,
  enabled: false,
} as const;

export type PoliticaDeCancelamento = {
  shop_id: string;
  free_window_hours: number;
  partial_window_hours: number;
  partial_percent: number;
  no_show_percent: number;
  enabled: boolean;
};

/**
 * LEITURA da política: nunca grava. Antes, sem linha, esta função fazia INSERT
 * da política padrão, e a loja em modo de leitura (teste encerrado) via a tela
 * quebrar com o erro da trava `dz23_write_gate`. Agora a linha só nasce no
 * primeiro "Salvar" (`updateCancellationPolicy`).
 *
 * `salva` diz se a política existe no banco. `podeAlterar` só é false quando a
 * trava (`dz23_can_write`) responde que a loja está em modo de leitura; aí a
 * tela desliga o salvar com o motivo (`semAlterar: "modo_leitura"`). Se a
 * consulta da trava falhar, o salvar fica ligado (a RLS decide e a recusa chega
 * traduzida) e `semAlterar: "nao_confirmada"` faz a tela avisar que não deu
 * para confirmar.
 * A autoridade continua na RLS: o salvar segue barrado no banco de todo jeito.
 */
export const getCancellationPolicy = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuthOuSuporte])
  .validator((d: { shopId: string }) => z.object({ shopId: z.string().uuid() }).parse(d))
  .handler(async ({ data, context }) => {
    const [lida, escrita] = await Promise.all([
      context.supabase
        .from("barber_cancellation_policies")
        .select(
          "shop_id, free_window_hours, partial_window_hours, partial_percent, no_show_percent, enabled",
        )
        .eq("shop_id", data.shopId)
        .maybeSingle(),
      context.supabase.rpc("dz23_can_write", { _shop_id: data.shopId }),
    ]);
    if (lida.error) {
      logger.error("[protecao] leitura da política falhou", {
        shop_id: data.shopId,
        code: lida.error.code,
      });
      throw new Error("Não foi possível ler a política de cancelamento deste estabelecimento.");
    }
    if (escrita.error) {
      logger.warn("[protecao] dz23_can_write falhou", {
        shop_id: data.shopId,
        code: escrita.error.code,
      });
    }
    const politica: PoliticaDeCancelamento = lida.data ?? {
      shop_id: data.shopId,
      ...POLITICA_INICIAL,
    };
    const semAlterar: "modo_leitura" | "nao_confirmada" | null =
      escrita.error || typeof escrita.data !== "boolean"
        ? "nao_confirmada"
        : escrita.data
          ? null
          : "modo_leitura";
    return {
      politica,
      salva: lida.data != null,
      podeAlterar: semAlterar !== "modo_leitura",
      semAlterar,
    };
  });

export const updateCancellationPolicy = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator(
    (d: {
      shopId: string;
      freeWindowHours: number;
      partialWindowHours: number;
      partialPercent: number;
      noShowPercent: number;
      enabled: boolean;
    }) =>
      z
        .object({
          shopId: z.string().uuid(),
          freeWindowHours: z.number().int().min(0).max(720),
          partialWindowHours: z.number().int().min(0).max(720),
          partialPercent: z.number().int().min(0).max(100),
          noShowPercent: z.number().int().min(0).max(100),
          enabled: z.boolean(),
        })
        .parse(d),
  )
  .handler(async ({ data, context }) => {
    const { error } = await context.supabase.from("barber_cancellation_policies").upsert(
      {
        shop_id: data.shopId,
        free_window_hours: data.freeWindowHours,
        partial_window_hours: data.partialWindowHours,
        partial_percent: data.partialPercent,
        no_show_percent: data.noShowPercent,
        enabled: data.enabled,
      },
      { onConflict: "shop_id" },
    );
    if (error) throw error;
    return { ok: true };
  });

// ---------------- Apply policy on cancel / no-show ----------------

function chargePercentFor(
  hoursUntil: number,
  policy: {
    free_window_hours: number;
    partial_window_hours: number;
    partial_percent: number;
  },
): number {
  if (hoursUntil >= policy.free_window_hours) return 0;
  if (hoursUntil >= policy.partial_window_hours) return policy.partial_percent;
  return policy.partial_percent; // inside partial window
}

/**
 * Quanto uma falta cobra: o preço do atendimento (reais) × `no_show_percent` da política
 * da loja, se a política estiver ligada, SEM descontar o sinal retido (quem desconta é o banco, com a
 * trava, e a prévia mostra a conta). Uma regra só, usada pelo `recordNoShow` (que é
 * quem DECIDE e grava o valor) e pela prévia da tela (que só informa).
 */
export function valorDaFalta(
  precoDoAtendimento: number | string | null | undefined,
  politica: { no_show_percent: number | null; enabled: boolean | null } | null | undefined,
): { percent: number; amount: number } {
  const percent = politica?.enabled ? Number(politica.no_show_percent ?? 0) : 0;
  const price = Number(precoDoAtendimento ?? 0);
  // CRITÉRIO (decisão do orquestrador, 2026-12-02): arredondamento comercial em
  // centavos inteiros, meio centavo para CIMA (Math.round de valor positivo).
  // `(33.33 * 50 / 100).toFixed(2)` dava 16.66 (ponto flutuante perdia o meio
  // centavo); arredondar centavos dá 16.67.
  const precoEmCentavos = Math.round(price * 100);
  const cobrancaEmCentavos = Math.round((precoEmCentavos * percent) / 100);
  return { percent, amount: cobrancaEmCentavos / 100 };
}

/**
 * Prévia da falta para a confirmação na tela: SÓ LEITURA e só informativa. O valor
 * cobrado continua sendo calculado e gravado no servidor pelo `recordNoShow`; nada do que
 * a tela mostra (ou manda) entra no evento de cobrança.
 */
export const previaDaFalta = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: { shopId: string; appointmentId: string }) =>
    z.object({ shopId: z.string().uuid(), appointmentId: z.string().uuid() }).parse(d),
  )
  .handler(async ({ data, context }) => {
    const admin = await loadAdmin();
    const { data: apt, error: aptErr } = await admin
      .from("appointments")
      .select("id, shop_id, professional_id, price")
      .eq("id", data.appointmentId)
      .eq("shop_id", data.shopId)
      .maybeSingle();
    if (aptErr) throw new Error("Não foi possível ler o atendimento.");
    if (!apt) return { ok: false as const, code: "NOT_FOUND" as const };

    // mesma conferência do recordNoShow; sem alcance responde como se não existisse
    const alcance = await alcanceDasFaltas(context.supabase, admin, apt.shop_id, context.userId);
    if (!alcanca(alcance, apt.professional_id))
      return { ok: false as const, code: "NOT_FOUND" as const };

    const [{ data: policy, error: polErr }, { data: jaExiste, error: evtErr }] = await Promise.all([
      admin
        .from("barber_cancellation_policies")
        .select("no_show_percent, enabled")
        .eq("shop_id", apt.shop_id)
        .maybeSingle(),
      admin
        .from("barber_no_show_events")
        .select("id, desfeita_em")
        .eq("appointment_id", apt.id)
        .maybeSingle(),
    ]);
    if (polErr || evtErr) throw new Error("Não foi possível ler a política de faltas.");

    // a mesma leitura do registro (brizu_gravar_evento_de_falta): o que já ficou retido desconta
    const { data: retidoCentavos, error: retidoErr } = await admin.rpc(
      "brizu_sinal_do_atendimento",
      { _appointment_id: apt.id },
    );
    if (retidoErr || typeof retidoCentavos !== "number")
      throw new Error("Não foi possível ler o valor pago online.");

    const { percent, amount: valor } = valorDaFalta(apt.price, policy);
    return {
      ok: true as const,
      percent,
      valor,
      retido: retidoCentavos / 100,
      amount: Math.max(0, Math.round(valor * 100) - retidoCentavos) / 100,
      precoDoAtendimento: Number(apt.price ?? 0),
      // falta desfeita não conta: marcar de novo reabre a cobrança
      jaRegistrada: Boolean(jaExiste && !jaExiste.desfeita_em),
    };
  });

/** Até quantos dias para trás a varredura de faltas sem registro olha. */
export const JANELA_FALTAS_SEM_REGISTRO_DIAS = 60;
const MAX_FALTAS_VARRIDAS = 500;

/**
 * Faltas SEM registro de cobrança na LOJA (não só no dia/visão da tela): atendimentos em
 * `no_show` dos últimos `JANELA_FALTAS_SEM_REGISTRO_DIAS` dias que não têm linha em
 * `barber_no_show_events`. SÓ LEITURA. Existe porque o registro é o passo 2 da falta: se
 * ele falhar e a página recarregar, o aviso em memória some; esta varredura independe da
 * grade carregada (dia não revisitado, carga da grade que falhou) e mantém a pendência
 * visível até alguém registrar. O profissional recebe só as dele. Sem acesso à loja:
 * `{ ok: false }` (não é erro de rede).
 */
export const faltasSemRegistro = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: { shopId: string }) => z.object({ shopId: z.string().uuid() }).parse(d))
  .handler(async ({ data, context }) => {
    const admin = await loadAdmin();
    const alcance = await alcanceDasFaltas(context.supabase, admin, data.shopId, context.userId);
    if (!alcance) return { ok: false as const, code: "SEM_ACESSO" as const };

    const desde = new Date(Date.now() - JANELA_FALTAS_SEM_REGISTRO_DIAS * 86_400_000);
    let consulta = admin
      .from("appointments")
      .select("id, starts_at, client:clients(name)")
      .eq("shop_id", data.shopId)
      .eq("status", "no_show")
      .gte("starts_at", desde.toISOString());
    if (alcance.profissionais !== "todos")
      consulta = consulta.in("professional_id", alcance.profissionais);
    const { data: faltas, error: aptErr } = await consulta
      .order("starts_at", { ascending: false })
      // teto + 1: sobrar uma linha é o que prova que há mais (500 exatas não é truncado)
      .limit(MAX_FALTAS_VARRIDAS + 1);
    if (aptErr) throw new Error("Não foi possível ler os atendimentos.");
    const lidas = (faltas ?? []) as Array<{
      id: string;
      starts_at: string;
      client: { name: string | null } | null;
    }>;
    const truncado = lidas.length > MAX_FALTAS_VARRIDAS;
    const lista = lidas.slice(0, MAX_FALTAS_VARRIDAS);
    if (lista.length === 0) return { ok: true as const, faltas: [], truncado: false };

    // em lotes: o filtro .in vai na URL, e 500 uuids passam do limite comum de proxy
    const registradas = new Set<string>();
    const ids = lista.map((f) => f.id);
    for (let i = 0; i < ids.length; i += 100) {
      const { data: eventos, error: evtErr } = await admin
        .from("barber_no_show_events")
        .select("appointment_id")
        .in("appointment_id", ids.slice(i, i + 100))
        // evento desfeito não é registro: falta marcada de novo depois de desfeita aparece
        .is("desfeita_em", null);
      if (evtErr) throw new Error("Não foi possível ler os registros de falta.");
      for (const e of eventos ?? []) registradas.add(e.appointment_id as string);
    }
    return {
      ok: true as const,
      faltas: lista
        .filter((f) => !registradas.has(f.id))
        .map((f) => ({ id: f.id, starts_at: f.starts_at, cliente: f.client?.name ?? null })),
      // passou do teto: há faltas mais antigas da janela que não foram conferidas
      truncado,
    };
  });

export type RespostaDesfazerFalta =
  | { ok: true; ja_desfeita: boolean; status?: string; tinha_registro?: boolean }
  | {
      ok: false;
      code:
        | "SEM_SESSAO"
        | "MOTIVO_OBRIGATORIO"
        | "NAO_ENCONTRADO"
        | "NAO_ESTA_EM_FALTA"
        | "COBRANCA_EM_ANDAMENTO"
        | "HORARIO_OCUPADO"
        | "STATUS_ANTERIOR_ENCERRADO"
        | "ORIGEM_DESCONHECIDA";
    };

/**
 * Desfazer uma falta marcada por engano. Toda a regra está no banco
 * (`brizu_desfazer_falta`, migração 20261124001880): só dona/gerência da loja do
 * atendimento (auth.uid() da SESSÃO do usuário, por isso a chamada usa
 * `context.supabase` e não o cliente admin), só antes da cobrança, motivo
 * obrigatório, tudo numa transação. Aqui só valida a entrada.
 */
export const desfazerFalta = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: { appointmentId: string; motivo: string }) =>
    z
      .object({
        appointmentId: z.string().uuid(),
        motivo: z.string().trim().min(3).max(500),
      })
      .parse(d),
  )
  .handler(async ({ data, context }): Promise<RespostaDesfazerFalta> => {
    const { data: r, error } = await context.supabase.rpc("brizu_desfazer_falta", {
      _appointment_id: data.appointmentId,
      _motivo: data.motivo,
    });
    if (error) throw new Error("Não foi possível desfazer a falta.");
    return r as RespostaDesfazerFalta;
  });

export const recordNoShow = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: { appointmentId: string; reason?: string }) =>
    z
      .object({
        appointmentId: z.string().uuid(),
        reason: z.string().max(500).optional(),
      })
      .parse(d),
  )
  .handler(async ({ data, context }) => {
    const admin = await loadAdmin();
    const { data: apt, error: aptErr } = await admin
      .from("appointments")
      .select("id, shop_id, professional_id")
      .eq("id", data.appointmentId)
      .single();
    if (aptErr || !apt) throw new Error("appointment not found");

    // antes de qualquer escrita com a chave do servidor: a equipe da loja, ou o profissional
    // no atendimento dele. Sem isso, qualquer conta fabricaria faltas de qualquer cliente.
    const alcance = await alcanceDasFaltas(context.supabase, admin, apt.shop_id, context.userId);
    if (!alcanca(alcance, apt.professional_id)) throw new Error("forbidden");

    // Valor decidido AQUI (servidor), com a mesma regra da prévia; a tela não manda valor.
    // O banco confere, com a trava, que o preço e a política ainda são os lidos aqui
    // (compara-e-troca); se mudaram no meio, responde VALOR_MUDOU e relemos (até 3 vezes).
    for (let tentativa = 1; tentativa <= 3; tentativa++) {
      const resposta = await tentarGravarFalta(admin, apt.id, apt.shop_id, data.reason);
      if (resposta !== "VALOR_MUDOU") return resposta;
    }
    throw new Error("O valor da falta mudou durante o registro. Tente de novo.");
  });

/** Uma tentativa de gravar a falta: lê preço e política, calcula e manda ao banco. */
async function tentarGravarFalta(
  admin: Awaited<ReturnType<typeof loadAdmin>>,
  appointmentId: string,
  shopId: string,
  reason: string | undefined,
) {
  // bloco mantido para o diff ficar legível (o corpo é o do antigo recordNoShow)
  {
    const { data: apt, error: aptErr } = await admin
      .from("appointments")
      .select("id, price")
      .eq("id", appointmentId)
      .single();
    if (aptErr || !apt) throw new Error("appointment not found");

    // Erro ao ler a política NÃO pode virar "sem política": isso gravaria uma falta de
    // valor zero e a cobrança se perderia calada. Falha aqui volta como erro (a tela
    // mantém o aviso com "Registrar de novo") e nada é gravado.
    const { data: policy, error: polErr } = await admin
      .from("barber_cancellation_policies")
      .select("no_show_percent, enabled")
      .eq("shop_id", shopId)
      .maybeSingle();
    if (polErr) throw new Error("Não foi possível ler a política de faltas.");

    const price = Number(apt.price ?? 0);
    const { percent, amount } = valorDaFalta(apt.price, policy);
    const data = { reason };

    /*
     * A gravação é do BANCO (brizu_gravar_evento_de_falta, migração 20261124001880), com
     * o atendimento e o evento travados (FOR UPDATE, mesma ordem do desfazer). Lá:
     *  - NO_SHOW_DOUBLE_CHARGE=0: falta já registrada devolve o evento e o valor GRAVADO
     *    (retry, duplo clique, outra pessoa), nunca um segundo evento cobrável;
     *  - só grava para atendimento que ESTÁ em falta, lido com a trava: um desfazer no
     *    meio não deixa cobrança para atendimento já restaurado (achado do Codex);
     *  - falta desfeita e marcada de novo reabre a mesma linha com o valor de agora.
     * O valor chega pronto daqui (regra única com a prévia); a tela não manda valor.
     * clients.total_no_shows NÃO é somado: o gatilho trg_appt_reliability recalcula o
     * contador pelos status (somar +1 à mão contava a falta em dobro).
     */
    const { data: gravado, error: gravErr } = await admin.rpc("brizu_gravar_evento_de_falta", {
      _appointment_id: apt.id,
      _service_value: price,
      _charge_percent: percent,
      _charge_amount: amount,
      _reason: data.reason ?? undefined,
    });
    if (gravErr) throw new Error("Não foi possível registrar a falta.");
    const r = gravado as
      | {
          ok: true;
          event_id: string;
          ja_registrada: boolean;
          charge_amount: number | string;
          charge_percent: number | string;
        }
      | { ok: false; code: "NAO_ESTA_EM_FALTA" | "NAO_ENCONTRADO" | "VALOR_MUDOU" };
    if (!r.ok) {
      // preço ou política mudou entre a leitura e a trava: quem chamou relê e tenta de novo
      if (r.code === "VALOR_MUDOU") return "VALOR_MUDOU" as const;
      // Recusa PERMANENTE (não é rede): resposta com código, para a tela não oferecer
      // "tentar de novo" que nunca vai passar. Fica no log (só id e código, sem dado pessoal).
      logger.warn("[revenue-protection] registro de falta recusado", {
        appointmentId: apt.id,
        code: r.code,
      });
      if (r.code === "NAO_ENCONTRADO") throw new Error("appointment not found");
      return { ok: false as const, code: "NAO_ESTA_EM_FALTA" as const };
    }
    return {
      ok: true as const,
      eventId: r.event_id,
      chargeAmount: Number(r.charge_amount),
      chargePercent: Number(r.charge_percent),
      ...(r.ja_registrada ? { alreadyRegistered: true as const } : {}),
    };
  }
}

export const applyCancellationPolicy = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: { appointmentId: string }) =>
    z.object({ appointmentId: z.string().uuid() }).parse(d),
  )
  .handler(async ({ data, context }) => {
    const admin = await loadAdmin();
    const { data: apt, error } = await admin
      .from("appointments")
      .select("id, shop_id, starts_at, price")
      .eq("id", data.appointmentId)
      .single();
    if (error || !apt) throw new Error("appointment not found");

    // SECURITY: caller must be a member of the appointment's shop — without
    // this check any authenticated user could probe arbitrary appointment
    // prices and timestamps by UUID.
    const { data: isMember } = await context.supabase.rpc("is_shop_member", {
      _shop_id: apt.shop_id,
      _user_id: context.userId,
    });
    if (!isMember) throw new Error("forbidden");

    const { data: policy } = await admin
      .from("barber_cancellation_policies")
      .select("*")
      .eq("shop_id", apt.shop_id)
      .maybeSingle();

    if (!policy || !policy.enabled) {
      return { ok: true, percent: 0, amount: 0, tier: "free" as const };
    }

    const hoursUntil = (new Date(apt.starts_at).getTime() - Date.now()) / 3_600_000;
    let percent = chargePercentFor(hoursUntil, policy);
    if (percent > 0) {
      // o banco sabe o que a hora sozinha não diz: movido pelo atraso do profissional, o cliente não paga (20261124003528)
      const { data: doBanco, error: semResposta } = await admin.rpc(
        "politica_de_cancelamento_do_agendamento",
        { _appointment_id: apt.id },
      );
      if (semResposta || !doBanco?.[0]) throw new Error("cancellation_policy_read_failed");
      if (!doBanco[0].cobra) percent = 0;
    }
    const price = Number(apt.price ?? 0);
    const amount = Number(((price * percent) / 100).toFixed(2));

    const tier =
      percent === 0 ? "free" : hoursUntil >= policy.partial_window_hours ? "partial" : "partial";

    return { ok: true, percent, amount, tier, hoursUntil: Math.round(hoursUntil) };
  });

// ---------------- Waiting List ----------------

export const listWaitingList = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: { shopId: string }) => z.object({ shopId: z.string().uuid() }).parse(d))
  .handler(async ({ data, context }) => {
    const [lista, quem] = await Promise.all([
      context.supabase
        .from("barber_waiting_list")
        .select(
          "id, status, window_start, window_end, offered_at, client:clients(id, name), service:services(name), professional:professionals(name)",
        )
        .eq("shop_id", data.shopId)
        .order("created_at", { ascending: false })
        .limit(100),
      context.supabase.rpc("brizu_fila_quem_reservou", { _shop_id: data.shopId }),
    ]);
    if (lista.error) throw lista.error;
    if (quem.error) throw quem.error;
    const reservaram = new Set(quem.data);
    // 3661: o telefone dos clientes da lista vem pela função de contato (da própria loja, com teto e registro)
    const linhas = (lista.data ?? []) as Array<
      Record<string, unknown> & { id: string; client: { id?: string; name?: string } | null }
    >;
    const ids = Array.from(
      new Set(linhas.map((l) => l.client?.id).filter((x): x is string => Boolean(x))),
    );
    const lotes: string[][] = [];
    for (let i = 0; i < ids.length; i += 50) lotes.push(ids.slice(i, i + 50));
    const respostasContato = (await Promise.all(
      lotes.map((lote) =>
        context.supabase.rpc("brizu_contatos_das_fichas", { _shop_id: data.shopId, _ids: lote }),
      ),
    )) as unknown as Array<{
      data: Array<{ id: string; phone: string }> | null;
      error: { message: string } | null;
    }>;
    // o erro da função de contato (teto estourado, sem permissão) não pode ser engolido: sem isto, todos os
    // telefones viravam null em silêncio — a lista mentia "sem contato". Igual a lista/quem acima, propaga.
    const erroContato = respostasContato.find((r) => r.error);
    if (erroContato?.error) throw erroContato.error;
    const fonePorId = new Map<string, string>();
    for (const { data: contatos } of respostasContato) {
      for (const c of contatos ?? []) fonePorId.set(c.id, c.phone);
    }
    return linhas.map((linha) => ({
      ...linha,
      client: linha.client
        ? {
            name: linha.client.name ?? null,
            phone: linha.client.id ? (fonePorId.get(linha.client.id) ?? null) : null,
          }
        : null,
      reservou: reservaram.has(linha.id),
    }));
  });

// ---------------- Dashboard metrics ----------------

export const revenueProtectionMetrics = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: { shopId: string; days?: number }) =>
    z
      .object({ shopId: z.string().uuid(), days: z.number().int().min(1).max(365).optional() })
      .parse(d),
  )
  .handler(async ({ data, context }) => {
    const days = data.days ?? 30;
    const since = new Date(Date.now() - days * 86_400_000).toISOString();
    // contagens e somas sem o corte de 1.000 linhas; leitura que falha lança (nunca zero calado)
    const { lerMetricasDeProtecao } = await import("@/lib/financeiro/protecao-leituras");
    return lerMetricasDeProtecao(context.supabase, data.shopId, since);
  });
