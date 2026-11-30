import { hojeNaLoja } from "@/lib/shop-clock";
import { logger } from "@/lib/logger";
// FASE 1 — Revenue Protection: cobrança real via Stripe + WhatsApp + auditoria
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";

async function loadAdmin() {
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  return supabaseAdmin;
}

/**
 * Cliente da Stripe no ambiente EFETIVO do deploy (ambienteStripe()). O ambiente
 * nunca vem de quem chama: antes o payload escolhia "sandbox"|"live", e um membro
 * podia cobrar de verdade num deploy de teste ou cobrar numa conta cujo webhook
 * este deploy recusa. `pedido` (legado, opcional) só é aceito se for o mesmo.
 */
async function loadStripe(pedido?: "sandbox" | "live") {
  const { createStripeClient, getStripeErrorMessage, ambienteStripe } =
    await import("@/lib/stripe.server");
  const env = ambienteStripe();
  if (pedido && pedido !== env) throw new Error("ambiente_stripe_divergente");
  return { stripe: createStripeClient(env), getStripeErrorMessage };
}

/**
 * Erro de configuração/ambiente da Stripe vira resposta humana, sem detalhe técnico,
 * mas com motivo distinto: ambiente pedido diferente do deploy NÃO é "indisponível
 * no momento" (não passa sozinho; quem chama tem de parar de mandar o ambiente).
 */
export async function stripeDoDeploy(pedido?: "sandbox" | "live") {
  try {
    return { ok: true as const, ...(await loadStripe(pedido)) };
  } catch (e) {
    const divergente = e instanceof Error && e.message === "ambiente_stripe_divergente";
    // só a AUSÊNCIA de chave é "indisponível"; chave trocada/malformada ou
    // ambiente inválido é configuração errada (quem opera não deve cobrar por fora
    // achando que é passageiro)
    const code = (e as { code?: string })?.code;
    // "ausente" só com prova (ErroConfigStripe sem chave); qualquer outro erro é
    // tratado como configuração incorreta, nunca como passageiro
    const ausente =
      (e as { name?: string })?.name === "ErroConfigStripe" && code === "STRIPE_NOT_CONFIGURED";
    logger.error("[revenue-charges] Stripe recusada", { divergente, code });
    return {
      ok: false as const,
      error: divergente
        ? "O ambiente de pagamento pedido não é o deste sistema."
        : ausente
          ? "Stripe indisponível no momento"
          : "A configuração de pagamento deste sistema está incorreta. Avise o suporte.",
    };
  }
}

async function loadHub() {
  return await import("./whatsapp-hub.server");
}

function normalizePhone(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const digits = raw.replace(/\D/g, "");
  if (digits.length < 10) return null;
  return digits.length <= 11 ? `55${digits}` : digits;
}

/**
 * Cria SetupIntent para o cliente capturar payment method (cartão off_session)
 * Retorna client_secret para o front montar Stripe Elements.
 */
export const setupClientPaymentMethod = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: { clientId: string; environment?: "sandbox" | "live" }) =>
    z
      .object({
        clientId: z.string().uuid(),
        // legado: o ambiente é sempre o do deploy; se vier, tem de ser o mesmo
        environment: z.enum(["sandbox", "live"]).optional(),
      })
      .parse(d),
  )
  .handler(async ({ data, context }) => {
    const admin = await loadAdmin();
    const s = await stripeDoDeploy(data.environment);
    if (!s.ok) return { error: s.error } as const;
    const { stripe, getStripeErrorMessage } = s;

    const { data: client, error } = await admin
      .from("clients")
      .select("id, shop_id, name, email, phone, stripe_customer_id")
      .eq("id", data.clientId)
      .single();
    if (error || !client) return { error: "cliente não encontrado" } as const;

    // verifica que o caller é membro do shop
    const { data: isMember } = await context.supabase.rpc("is_shop_member", {
      _shop_id: client.shop_id,
      _user_id: context.userId,
    });
    if (!isMember) return { error: "sem acesso a este cliente" } as const;

    try {
      let customerId = client.stripe_customer_id as string | null;
      if (!customerId) {
        const customer = await stripe.customers.create({
          name: client.name,
          email: client.email ?? undefined,
          phone: client.phone ?? undefined,
          metadata: { dz23_client_id: client.id, dz23_shop_id: client.shop_id },
        });
        customerId = customer.id;
        await admin.from("clients").update({ stripe_customer_id: customerId }).eq("id", client.id);
      }

      const si = await stripe.setupIntents.create({
        customer: customerId,
        payment_method_types: ["card"],
        usage: "off_session",
        metadata: { dz23_client_id: client.id },
      });

      return {
        clientSecret: si.client_secret!,
        customerId,
        setupIntentId: si.id,
      };
    } catch (e) {
      return { error: getStripeErrorMessage(e) } as const;
    }
  });

/**
 * Persiste payment_method capturado no front como default off-session.
 */
export const attachClientPaymentMethod = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: { clientId: string; paymentMethodId: string }) =>
    z
      .object({
        clientId: z.string().uuid(),
        paymentMethodId: z.string().min(3),
      })
      .parse(d),
  )
  .handler(async ({ data, context }) => {
    const admin = await loadAdmin();
    // SECURITY: verify caller is member of the client's shop before allowing
    // any write — otherwise any authenticated user could overwrite arbitrary
    // clients' Stripe payment method (fraud / billing DoS).
    const { data: client, error: cErr } = await admin
      .from("clients")
      .select("shop_id")
      .eq("id", data.clientId)
      .maybeSingle();
    if (cErr || !client) return { error: "cliente não encontrado" } as const;
    const { data: isMember } = await context.supabase.rpc("is_shop_member", {
      _shop_id: client.shop_id,
      _user_id: context.userId,
    });
    if (!isMember) return { error: "sem acesso a este cliente" } as const;

    const { error } = await admin
      .from("clients")
      .update({ default_payment_method_id: data.paymentMethodId })
      .eq("id", data.clientId);
    if (error) return { error: error.message } as const;
    return { ok: true } as const;
  });

/**
 * Cobra um evento de no-show registrado: cria PaymentIntent off_session,
 * atualiza status, registra financeiro e notifica via WhatsApp.
 */
export const chargeNoShowEvent = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: { eventId: string; environment?: "sandbox" | "live" }) =>
    z
      .object({
        eventId: z.string().uuid(),
        // legado: o ambiente é sempre o do deploy; se vier, tem de ser o mesmo
        environment: z.enum(["sandbox", "live"]).optional(),
      })
      .parse(d),
  )
  .handler(async ({ data, context }) => {
    const admin = await loadAdmin();

    const { data: evt, error: eErr } = await admin
      .from("barber_no_show_events")
      .select(
        "id, shop_id, client_id, appointment_id, scheduled_at, charge_amount, charge_status, stripe_payment_intent_id",
      )
      .eq("id", data.eventId)
      .single();
    if (eErr || !evt) return { error: "evento não encontrado" } as const;

    const { data: isMember } = await context.supabase.rpc("is_shop_member", {
      _shop_id: evt.shop_id,
      _user_id: context.userId,
    });
    if (!isMember) return { error: "sem acesso a este shop" } as const;

    /*
     * 'paid' é o valor que a CHECK do banco define (failed|paid|pending|
     * registered|waived). Esta guarda comparava com 'succeeded', que NUNCA foi
     * gravado porque também não existe — então ela nunca casava e a mesma falta
     * podia ser cobrada de novo. O relatório de receita, aliás, já filtrava por
     * 'paid': era o único lugar falando a língua do banco.
     */
    if (evt.charge_status === "paid")
      return { error: "evento já cobrado", paymentIntentId: evt.stripe_payment_intent_id } as const;

    const amount = Number(evt.charge_amount ?? 0);
    if (amount <= 0) {
      await admin
        .from("barber_no_show_events")
        // 'waived' = dispensado, que é o que "valor zero" significa. 'skipped'
        // não existe na CHECK e este UPDATE falhava sem ninguém ver.
        .update({ charge_status: "waived", stripe_error: "valor zero" })
        .eq("id", evt.id);
      return { error: "valor de cobrança é zero" } as const;
    }

    const { data: client } = await admin
      .from("clients")
      .select("id, name, phone, stripe_customer_id, default_payment_method_id")
      .eq("id", evt.client_id!)
      .maybeSingle();

    if (!client?.stripe_customer_id || !client?.default_payment_method_id) {
      await admin
        .from("barber_no_show_events")
        .update({
          charge_status: "failed",
          stripe_error: "cliente sem cartão cadastrado (rode setupClientPaymentMethod)",
        })
        .eq("id", evt.id);
      return { error: "cliente sem cartão cadastrado" } as const;
    }

    const s = await stripeDoDeploy(data.environment);
    if (!s.ok) return { error: s.error } as const;
    const { stripe, getStripeErrorMessage } = s;
    const amountCents = Math.round(amount * 100);

    try {
      const pi = await stripe.paymentIntents.create({
        amount: amountCents,
        currency: "brl",
        customer: client.stripe_customer_id,
        payment_method: client.default_payment_method_id,
        off_session: true,
        confirm: true,
        description: `Brizu — Cobrança de falta (${evt.id})`,
        metadata: {
          dz23_event_id: evt.id,
          dz23_shop_id: evt.shop_id,
          dz23_client_id: evt.client_id ?? "",
        },
      });

      const succeeded = pi.status === "succeeded";
      const { error: evtUpdErr } = await admin
        .from("barber_no_show_events")
        .update({
          stripe_payment_intent_id: pi.id,
          charge_status: succeeded ? "paid" : "failed",
          charged_at: succeeded ? new Date().toISOString() : null,
          stripe_error: succeeded ? null : `status=${pi.status}`,
        })
        .eq("id", evt.id);
      /*
       * O CARTÃO JÁ FOI COBRADO neste ponto. Se o estado não for gravado, a
       * guarda de "já cobrado" não vê nada e a MESMA falta pode ser cobrada de
       * novo. Falhar alto, com o PaymentIntent no log, é o que permite
       * reconciliar — e é melhor que um erro silencioso que vira cobrança dupla.
       */
      if (evtUpdErr) {
        logger.error("[revenue-charges] cobrança feita mas estado NÃO gravado", evtUpdErr, {
          eventId: evt.id,
          paymentIntentId: pi.id,
          succeeded,
        });
        throw new Error(`NO_SHOW_STATE_PERSIST_FAILED:${evtUpdErr.message}`);
      }

      if (succeeded) {
        // Finance entry
        const { data: cat } = await admin
          .from("finance_categories")
          .select("id")
          .eq("shop_id", evt.shop_id)
          .eq("kind", "income")
          .ilike("name", "Multa%")
          .maybeSingle();
        let catId = cat?.id as string | undefined;
        if (!catId) {
          const { data: created } = await admin
            .from("finance_categories")
            .insert({
              shop_id: evt.shop_id,
              name: "Multa por falta",
              kind: "income",
              color: "#ef4444",
            })
            .select("id")
            .single();
          catId = created?.id;
        }
        if (catId) {
          const { error: feErr } = await admin.from("finance_entries").insert({
            shop_id: evt.shop_id,
            category_id: catId,
            kind: "income",
            amount_cents: amountCents,
            description: `Cobrança automática de falta — ${client.name}`,
            entry_date: hojeNaLoja(),
          });
          // Receita cobrada e não lançada no razão = caixa que não bate. Não
          // desfaz a cobrança (ela já aconteceu), mas não pode sumir.
          if (feErr) {
            logger.error("[revenue-charges] receita da falta NÃO lançada no razão", feErr, {
              eventId: evt.id,
              paymentIntentId: pi.id,
              amountCents,
            });
          }
        }

        // WhatsApp
        const phone = normalizePhone(client.phone);
        if (phone) {
          try {
            const hub = await loadHub();
            const text = `Olá ${client.name}, registramos sua falta e cobramos R$ ${amount.toFixed(
              2,
            )} no cartão cadastrado conforme nossa política. Recibo: ${pi.id}.`;
            await hub.sendText({
              to: phone,
              text,
              shopId: evt.shop_id,
              externalId: `no-show-charge:${evt.id}`,
            });
          } catch (whErr) {
            logger.warn("notificação WhatsApp falhou", whErr);
          }
        }

        return { ok: true, paymentIntentId: pi.id, amountCents } as const;
      }

      return { error: `Stripe status=${pi.status}`, paymentIntentId: pi.id } as const;
    } catch (e) {
      const msg = getStripeErrorMessage(e);
      await admin
        .from("barber_no_show_events")
        .update({ charge_status: "failed", stripe_error: msg })
        .eq("id", evt.id);
      return { error: msg } as const;
    }
  });

export const listNoShowEvents = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: { shopId: string; limit?: number }) =>
    z.object({ shopId: z.string().uuid(), limit: z.number().int().max(200).optional() }).parse(d),
  )
  .handler(async ({ data, context }) => {
    const { data: rows, error } = await context.supabase
      .from("barber_no_show_events")
      .select(
        "id, scheduled_at, charge_amount, charge_status, stripe_payment_intent_id, stripe_error, charged_at, created_at, client:clients(name, phone, stripe_customer_id, default_payment_method_id)",
      )
      .eq("shop_id", data.shopId)
      .order("created_at", { ascending: false })
      .limit(data.limit ?? 50);
    if (error) throw error;
    return rows ?? [];
  });
