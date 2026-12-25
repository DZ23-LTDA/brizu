// Server function para criação manual de agendamentos pela agenda admin.
//
// Pela função do banco book_appointment_admin_authorized (service_role), com o ator =
// o usuário da SESSÃO (context.userId; nunca do corpo da requisição). Ela confere o
// escopo do ator na loja (lock_appointment_actor_scope: dona, owner/admin/manager/
// reception, ou o profissional só na própria agenda) e delega à book_appointment_admin
// (choque de horário, bloqueio, trava do profissional). Antes este servidor chamava a
// book_appointment_admin direto, que não tem EXECUTE para ninguém (nem service_role):
// criar agendamento pela Agenda dava "permission denied for function" (lote 001940).
import { createServerFn } from "@tanstack/react-start";
import { mensagemParaONavegador } from "@/lib/infra/erro-para-o-navegador";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { logger } from "@/lib/infra/logger";

const Input = z.object({
  shop_id: z.string().uuid(),
  professional_id: z.string().uuid(),
  service_id: z.string().uuid(),
  client_id: z.string().uuid(),
  starts_at: z.string(),
  ends_at: z.string(),
  // o preço gravado é o do serviço cadastrado (ver abaixo); o da tela só confere
  // (diferente: PRECO_DIVERGENTE)
  price: z.number().nonnegative().optional(),
  notes: z.string().optional().nullable(),
  // a equipe viu o aviso de conflito com a agenda do Google do profissional e
  // confirmou marcar por cima (decisão E1, migração 20261124002320)
  confirmar_google: z.boolean().optional(),
  // a equipe viu o aviso de horário fora do expediente da loja e confirmou
  // (decisão E2, migração 20261124002370)
  confirmar_expediente: z.boolean().optional(),
});

export const bookAppointmentAdmin = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: unknown) => Input.parse(d))
  .handler(async ({ data, context }) => {
    // defesa em profundidade antes de usar service_role: o usuário tem vínculo com a
    // loja (a função do banco confere o escopo completo do ator)
    const { data: isMember, error: memberErr } = await context.supabase.rpc("is_shop_member", {
      _shop_id: data.shop_id,
      _user_id: context.userId,
    });
    if (memberErr) throw new Error(memberErr.message);
    if (!isMember) return { ok: false as const, appointment_id: null, error: "not_authorized" };

    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    // preço e duração do serviço CADASTRADO nesta loja, não do corpo da requisição
    // (auditoria, rodada 6): com o corpo, a recepção criaria atendimento de R$ 0 para
    // um serviço de R$ 90 sem gastar sessão de pacote; o fim tem de ser início +
    // duração, como no agendamento com pacote
    // (o do profissional escolhido, quando ele tem valor próprio)
    const { lerValorDoServico } = await import("@/lib/agenda/valor-do-servico.server");
    const lido = await lerValorDoServico({
      shopId: data.shop_id,
      serviceId: data.service_id,
      professionalId: data.professional_id,
    });
    if (!lido.ok) return { ok: false as const, appointment_id: null, error: "internal_error" };
    const svc = lido.valor;
    const inicio = new Date(data.starts_at).getTime();
    const fim = new Date(data.ends_at).getTime();
    if (
      !svc ||
      !Number.isFinite(inicio) ||
      !Number.isFinite(fim) ||
      fim - inicio !== svc.duration_minutes * 60000
    ) {
      return { ok: false as const, appointment_id: null, error: "DURACAO_INVALIDA" };
    }
    // a tela mostrou um preço; se o cadastro mudou no meio, recusa em vez de gravar
    // outro valor calado (auditoria, rodada 7)
    if (data.price !== undefined && Number(data.price) !== svc.price) {
      return { ok: false as const, appointment_id: null, error: "PRECO_DIVERGENTE" };
    }
    const { data: rpcData, error } = await supabaseAdmin.rpc("book_appointment_admin_authorized", {
      // o ator vem da sessão autenticada (middleware), não do que a tela mandou
      _actor_id: context.userId,
      _shop_id: data.shop_id,
      _professional_id: data.professional_id,
      _service_id: data.service_id,
      _client_id: data.client_id,
      _starts_at: data.starts_at,
      _ends_at: data.ends_at,
      _price: svc.price,
      _notes: data.notes ?? undefined,
      _confirmar_google: data.confirmar_google === true,
      _confirmar_expediente: data.confirmar_expediente === true,
    });
    // fora do escopo da loja: a função recusa com 42501 'not_authorized'
    if (error?.code === "42501" || error?.message === "not_authorized") {
      return { ok: false as const, appointment_id: null, error: "not_authorized" };
    }
    const row = (Array.isArray(rpcData) ? rpcData[0] : rpcData) as
      | { ok: boolean; appointment_id: string | null; error: string | null }
      | null
      | undefined;
    // impasse de travas no banco (40P01): nada gravado, tentar de novo resolve
    if (error?.code === "40P01") {
      return { ok: false as const, appointment_id: null, error: "try_again" };
    }
    if (error)
      return { ok: false as const, appointment_id: null, error: mensagemParaONavegador(error) };
    if (!row) return { ok: false as const, appointment_id: null, error: "empty_response" };
    // horário segurado por uma reserva viva do pagamento online (20261124002310):
    // a tela diz até quando ela vale (só a validade sai daqui, nada do cliente)
    let ate: string | null = null;
    if (!row.ok && row.error === "horario_reservado_pagamento") {
      // (o fim é o do corpo, já conferido acima contra a duração do serviço: o
      // mesmo que foi à função do banco)
      const { data: hold, error: holdErr } = await supabaseAdmin
        .from("appointment_holds")
        .select("expires_at")
        .eq("shop_id", data.shop_id)
        .eq("professional_id", data.professional_id)
        .gt("expires_at", new Date().toISOString())
        .lt("starts_at", data.ends_at)
        .gt("ends_at", data.starts_at)
        .order("expires_at", { ascending: false })
        .limit(1)
        .maybeSingle();
      // sem a validade, a recusa sai sem o horário (a mensagem continua certa)
      if (holdErr) logger.warn("[agenda] validade da reserva indisponível", holdErr.code);
      ate = hold?.expires_at ?? null;
    }
    return {
      ok: row.ok,
      appointment_id: row.appointment_id,
      error: row.error,
      ...(ate ? { ate } : {}),
    };
  });
