// Server functions públicas para consulta de disponibilidade.
// Usadas pela página /agendar/[slug] e por qualquer cliente do app.
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { CURRENT_VERTICAL } from "@/lib/marketplace/current-vertical";
import { belongsToVertical } from "@/lib/marketplace/verticals";
import {
  estadoDaDisponibilidade,
  NOTA_DE_LIMITE,
  type EstadoDaDisponibilidade,
} from "@/lib/disponibilidade-estado";

const semResposta = (nota: string) => ({
  slots: [],
  notes: [nota],
  // loja não confirmada ou consulta barrada: não é um dia sem horário
  estado: "falha" as EstadoDaDisponibilidade,
});
const unavailable = () => semResposta("shop_not_available");

export const getPublicAvailability = createServerFn({ method: "POST" })
  .validator(
    (d: {
      shopId: string;
      dateISO: string;
      professionalId?: string | null;
      serviceId?: string | null;
      durationMinutes?: number;
    }) =>
      z
        .object({
          shopId: z.string().uuid(),
          dateISO: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
          professionalId: z.string().uuid().nullable().optional(),
          serviceId: z.string().uuid().nullable().optional(),
          durationMinutes: z.number().int().min(5).max(480).optional(),
        })
        .parse(d),
  )
  .handler(async ({ data }) => {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { jaBarrado, liberadoPeloLimite } =
      await import("./agenda/expediente/limite-de-horarios.server");
    const barrar = async () => {
      const { setResponseStatus } = await import("@tanstack/react-start/server");
      setResponseStatus(429);
      return semResposta(NOTA_DE_LIMITE);
    };
    // quem já passou do teto nesta janela não gera nenhuma leitura
    if (await jaBarrado(data.shopId)) return barrar();
    // Uma ida ao banco para todas as checagens (antes eram duas em sequência):
    // a elegibilidade do profissional corre junto; o resultado só vale se a loja passar.
    // O limite é contado junto, para não somar espera ao cliente.
    const [
      liberado,
      { data: shop, error: shopError },
      { data: ready, error: readyError },
      serviceResult,
      eligibleResult,
    ] = await Promise.all([
      liberadoPeloLimite(data.shopId),
      supabaseAdmin
        .from("shops")
        .select("business_type, marketplace_visible, bookings_enabled, timezone")
        .eq("id", data.shopId)
        .maybeSingle(),
      supabaseAdmin.rpc("dz23_shop_ready_for_booking", {
        _shop_id: data.shopId,
      }),
      data.serviceId
        ? supabaseAdmin
            .from("public_services")
            .select("id, shop_id, duration_minutes")
            .eq("id", data.serviceId)
            .eq("shop_id", data.shopId)
            .maybeSingle()
        : Promise.resolve({ data: null, error: null }),
      // O resultado só é lido se a loja passar nas checagens acima (nada dele sai
      // na resposta de loja reprovada). Se a leitura LANÇAR, vira erro e a resposta
      // é "indisponível", como antes, em vez de derrubar a consulta inteira.
      data.professionalId && data.serviceId
        ? Promise.resolve(
            supabaseAdmin.rpc("list_public_booking_professionals", {
              _shop_id: data.shopId,
              _service_id: data.serviceId,
            }),
          ).catch((erro: unknown) => ({ data: null, error: erro }))
        : Promise.resolve({ data: null, error: null }),
    ]);

    // barrado: o cálculo da agenda (a parte cara) não roda
    if (!liberado) return barrar();

    const businessType = shop?.business_type?.trim().toLowerCase();
    const service = serviceResult.data as {
      id: string;
      shop_id: string;
      duration_minutes: number;
    } | null;
    if (
      shopError ||
      readyError ||
      ready !== true ||
      !belongsToVertical(CURRENT_VERTICAL, businessType) ||
      shop?.marketplace_visible !== true ||
      shop?.bookings_enabled !== true ||
      serviceResult.error ||
      (data.serviceId && !service)
    ) {
      return unavailable();
    }

    if (data.professionalId && data.serviceId) {
      const { data: eligible, error: eligibleError } = eligibleResult;
      const professionals = (eligible ?? []) as Array<{ id: string }>;
      if (
        eligibleError ||
        !professionals.some((professional) => professional.id === data.professionalId)
      ) {
        return unavailable();
      }
    }

    const { computeShopAvailability } = await import("./availability.server");
    const resposta = await computeShopAvailability({
      shopId: data.shopId,
      dateISO: data.dateISO,
      professionalId: data.professionalId ?? null,
      serviceId: data.serviceId ?? null,
      // o mesmo shops.timezone da leitura acima: o motor não lê a loja de novo
      fusoDaLoja: (shop as { timezone?: string | null } | null)?.timezone ?? null,
      incluirOcupados: true,
    });
    return { ...resposta, estado: estadoDaDisponibilidade(resposta) };
  });

/**
 * Horários livres para AGENDAR (painel interno), usados quando o horário pedido está ocupado: a
 * recepção vê os mais próximos e troca o horário sem recomeçar (A5). Autenticada e só para quem é da
 * loja com o mesmo direito de criar agendamento (o profissional só na própria agenda); a duração é a do serviço CADASTRADO na loja,
 * com a própria do profissional, nunca a do corpo; o motor é o mesmo da agenda pública e da remarcação, só dentro do expediente. Nada
 * é gravado: a gravação continua decidida pelo banco, que confere o horário de novo.
 */
export const getHorariosLivresParaAgendar = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: { shopId: string; professionalId: string; serviceId: string; dateISO: string }) =>
    z
      .object({
        shopId: z.string().uuid(),
        professionalId: z.string().uuid(),
        serviceId: z.string().uuid(),
        dateISO: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
      })
      .parse(d),
  )
  .handler(async ({ data, context }) => {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    // o MESMO direito que a criação do agendamento exige: operação da loja, ou o profissional só na
    // própria agenda. A regra é UMA só, a do banco (lock_appointment_actor_scope, pelo wrapper
    // brizu_escopo_do_ator_na_agenda: operator, professional ou NULL). O ator é a SESSÃO
    // (context.userId), nunca o corpo; quem não tem o direito não gasta o teto nem lê nada.
    const { data: escopo, error: escopoErro } = await supabaseAdmin.rpc(
      "brizu_escopo_do_ator_na_agenda",
      { _actor_id: context.userId, _shop_id: data.shopId, _professional_id: data.professionalId },
    );
    // falha de leitura não é "sem direito": erro de servidor, nunca uma leitura liberada
    if (escopoErro) throw new Error(escopoErro.message);
    if (escopo !== "operator" && escopo !== "professional") throw new Error("forbidden");

    // cada leitura aciona o motor de disponibilidade: um teto por pessoa e loja (a tela chama uma vez por
    // recusa do banco, bem abaixo disto), cobrado só de quem já foi autorizado
    const { checkRateLimit } = await import("@/lib/infra/rate-limit.server");
    const rl = await checkRateLimit(`horarios:livres:${context.userId}:${data.shopId}`, 30, 300);
    if (!rl.allowed) throw new Error("Muitas tentativas. Aguarde um instante.");

    // o serviço e o profissional são DESTA loja (nunca o que o corpo disser de outra)
    const [{ data: svc, error: svcErr }, { data: pro, error: proErr }] = await Promise.all([
      supabaseAdmin
        .from("services")
        .select("id, duration_minutes")
        .eq("id", data.serviceId)
        .eq("shop_id", data.shopId)
        // serviço desativado não se agenda (a gravação o recusa): não sugere horário para ele
        .eq("active", true)
        .maybeSingle(),
      supabaseAdmin
        .from("professionals")
        .select("id")
        .eq("id", data.professionalId)
        .eq("shop_id", data.shopId)
        .maybeSingle(),
    ]);
    // falha de leitura é erro (não "sem horários"); serviço ou profissional que não são desta loja, ou um
    // serviço sem duração válida, não têm horários
    if (svcErr) throw new Error(svcErr.message);
    if (proErr) throw new Error(proErr.message);
    const duracao = Number(svc?.duration_minutes);
    if (!svc || !pro || !Number.isFinite(duracao) || duracao <= 0)
      return { horarios: [] as string[] };

    const { computeShopAvailability } = await import("./availability.server");
    const resposta = await computeShopAvailability({
      shopId: data.shopId,
      dateISO: data.dateISO,
      professionalId: data.professionalId,
      serviceId: data.serviceId,
      somenteNoExpediente: true,
      // a equipe grava por book_appointment_safe, que não exige o vínculo profissional-serviço
      qualquerProfissionalDaLoja: true,
    });
    // SÓ os horários ("HH:MM"): nenhum nome, instante, id, horário ocupado ou nota do motor sai daqui
    return { horarios: resposta.slots.map((slot) => slot.label) };
  });

/**
 * Disponibilidade para REMARCAR um agendamento existente.
 *
 * Difere da consulta pública em dois pontos, e os dois importam:
 *
 * 1. O horário atual do próprio agendamento é excluído do cálculo de ocupação.
 *    Sem isso o motor esconde justamente a faixa que o cliente já ocupa, e
 *    "adiar em 30 minutos" — o caso mais comum de remarcação — aparece como
 *    indisponível.
 * 2. Exige sessão, e só aceita agendamento que a RLS do próprio chamador
 *    enxerga. `excludeAppointmentId` remove um bloqueio da agenda; deixá-lo
 *    aberto ao público deixaria qualquer um apagar da vista alheia o horário de
 *    um UUID adivinhado. `book_appointment_safe` ainda barraria a reserva, mas
 *    a agenda exibida já teria mentido.
 *
 * E segue a MESMA regra de reschedule_appointment_authorized (migração
 * 20261124002030), para a lista só mostrar o que o banco aceita:
 * - a duração é a GRAVADA no agendamento (ends_at - starts_at), não a do
 *   serviço hoje; duração inválida não lista nada (o banco recusa com
 *   invalid_time);
 * - a trava (hold) do próprio cliente não esconde o horário dele;
 * - só horários dentro do expediente (cabeNoExpediente).
 */
export const getRescheduleAvailability = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: { appointmentId: string; dateISO: string; professionalId?: string }) =>
    z
      .object({
        appointmentId: z.string().uuid(),
        dateISO: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
        // A1b (trocar profissional): os horários livres do NOVO profissional, no mesmo serviço
        professionalId: z.string().uuid().optional(),
      })
      .parse(d),
  )
  .handler(async ({ data, context }) => {
    // cada consulta calcula a agenda de um dia inteiro: teto por conta, antes de qualquer leitura
    const { checkRateLimit } = await import("@/lib/infra/rate-limit.server");
    const limite = await checkRateLimit(`horarios:remarcar:conta:${context.userId}`, 60, 60);
    if (!limite.allowed) throw new Error("Muitas consultas em sequência. Aguarde um instante.");
    const { data: apt, error } = await context.supabase
      .from("appointments")
      .select("id, shop_id, professional_id, service_id, starts_at, ends_at")
      .eq("id", data.appointmentId)
      .maybeSingle();
    if (error || !apt) throw new Error("forbidden");

    const { computeShopAvailability, opcoesDaRemarcacao } = await import("./availability.server");
    const opcoes = opcoesDaRemarcacao(apt, data.dateISO, context.userId);
    if (!opcoes) return { slots: [], notes: ["invalid_time"] };
    if (data.professionalId && data.professionalId !== apt.professional_id) {
      // trocar de profissional é de quem opera a agenda, e o destino tem de atender o serviço (a recusa final
      // é do banco: brizu_mover_atendimento); aqui só se evita oferecer horário de quem não pode receber
      const { profissionaisParaTroca } =
        await import("@/lib/agenda/profissionais-para-troca.server");
      const lista = await profissionaisParaTroca(context.userId, apt);
      if (!lista.some((p) => p.id === data.professionalId)) throw new Error("forbidden");
      // a duração do novo profissional: com a antiga, a lista oferecia horário que o banco recusa
      const { lerValorDoServico } = await import("@/lib/agenda/valor-do-servico.server");
      const { minutosDepoisDaTroca } = await import("@/lib/agenda/troca-de-valor");
      const onde = { shopId: apt.shop_id, serviceId: apt.service_id };
      const [atual, novo] = await Promise.all([
        lerValorDoServico({ ...onde, professionalId: apt.professional_id }),
        lerValorDoServico({ ...onde, professionalId: data.professionalId }),
      ]);
      if (!atual.ok || !novo.ok) throw new Error("valor_do_servico_indisponivel");
      return computeShopAvailability({
        ...opcoes,
        professionalId: data.professionalId,
        durationMinutes: minutosDepoisDaTroca(
          opcoes.durationMinutes,
          atual.valor?.duration_minutes,
          novo.valor?.duration_minutes,
        ),
      });
    }
    return computeShopAvailability(opcoes);
  });

/**
 * A1b: quem pode receber este atendimento no lugar do profissional atual: ativos, da loja, que atendem o
 * serviço dele (o mesmo vínculo que as reservas e o banco exigem). Só para quem opera a agenda.
 */
export const listarProfissionaisParaTroca = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: { appointmentId: string }) =>
    z.object({ appointmentId: z.string().uuid() }).parse(d),
  )
  .handler(async ({ data, context }) => {
    const { data: apt, error } = await context.supabase
      .from("appointments")
      .select("id, shop_id, professional_id, service_id")
      .eq("id", data.appointmentId)
      .maybeSingle();
    if (error || !apt) throw new Error("forbidden");
    const { profissionaisParaTroca } = await import("@/lib/agenda/profissionais-para-troca.server");
    return { profissionais: await profissionaisParaTroca(context.userId, apt) };
  });
