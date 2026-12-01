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

/**
 * Regra ÚNICA para mexer no cartão salvo do cliente e cobrar falta (correção
 * 2c, decisão do orquestrador): dona ou gerência DAQUELA loja
 * (`brizu_gerencia_da_loja`: dona, membro owner/admin/manager; sem o super_admin
 * da plataforma). Recepção e profissional não. O banco segue a mesma regra
 * para as colunas de cartão de `clients` (migração 20261124001660). Erro na
 * conferência fecha.
 */
export const SO_GERENCIA =
  "Só a dona ou a gerência da loja pode cadastrar o cartão do cliente ou cobrar a falta.";

type ClienteRpc = {
  rpc: (
    fn: "brizu_gerencia_da_loja",
    args: { _shop_id: string; _user_id: string },
  ) => PromiseLike<{ data: boolean | null; error: unknown }>;
};

/**
 * Recusa (ou null para seguir). Não é gerência = aviso SO_GERENCIA; erro ao
 * conferir = "tente de novo" (não diz que a pessoa não tem permissão); nos dois
 * casos nada é cobrado. A regra é `brizu_gerencia_da_loja` (migração
 * 20261124001660): dona ou membro owner/admin/manager DAQUELA loja, sem o
 * super_admin da plataforma; a mesma do gatilho do banco. Chamada pelo cliente
 * do servidor (a função só é executável por service_role), com o usuário que o
 * middleware autenticou.
 */
async function recusaSemGerencia(
  _supabase: unknown,
  shopId: string,
  userId: string,
): Promise<null | { error: string; codigo: "SO_GERENCIA" | "TENTAR_DE_NOVO" }> {
  const admin = await loadAdmin();
  const { data, error } = await (admin as unknown as ClienteRpc).rpc("brizu_gerencia_da_loja", {
    _shop_id: shopId,
    _user_id: userId,
  });
  if (error) {
    logger.error("[revenue-charges] conferência de gerência falhou (não cobra)", { shopId });
    return {
      error: "Não deu para conferir a permissão agora. Tente de novo.",
      codigo: "TENTAR_DE_NOVO",
    };
  }
  return data === true ? null : { error: SO_GERENCIA, codigo: "SO_GERENCIA" };
}

type StripeDoDeploy = Extract<Awaited<ReturnType<typeof stripeDoDeploy>>, { ok: true }>["stripe"];

/**
 * O customer gravado é DESTE cliente e DESTA loja? (achado do Codex, correção
 * 2c): confere na Stripe a metadata que o próprio servidor grava ao criar o
 * customer. Customer apagado, de outra conta ou de outro cliente = não usa.
 */
async function customerDoCliente(
  stripe: StripeDoDeploy,
  customerId: string,
  cliente: { id: string; shop_id: string },
): Promise<boolean> {
  const c = await stripe.customers.retrieve(customerId);
  if ((c as { deleted?: boolean }).deleted) return false;
  const meta = (c as { metadata?: Record<string, string> }).metadata ?? {};
  return meta.dz23_client_id === cliente.id && meta.dz23_shop_id === cliente.shop_id;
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

    // dinheiro: só a dona ou a gerência cadastra cartão (correção 2c)
    const recusa = await recusaSemGerencia(context.supabase, client.shop_id, context.userId);
    if (recusa) return recusa;

    try {
      let customerId = client.stripe_customer_id as string | null;
      if (customerId && !(await customerDoCliente(stripe, customerId, client))) {
        logger.error("[revenue-charges] customer gravado não é deste cliente (não usa)", {
          clientId: client.id,
        });
        return {
          error: "O cadastro deste cliente na Stripe não confere. Avise o suporte.",
          codigo: "CADASTRO_NAO_CONFERE",
        } as const;
      }
      if (!customerId) {
        const customer = await stripe.customers.create(
          {
            name: client.name,
            email: client.email ?? undefined,
            phone: client.phone ?? undefined,
            metadata: { dz23_client_id: client.id, dz23_shop_id: client.shop_id },
          },
          // mesma chave por cliente: se a gravação abaixo falhar e alguém tentar
          // de novo, a Stripe devolve o MESMO customer (sem órfãos)
          { idempotencyKey: `brizu-cliente-${client.id}` },
        );
        customerId = customer.id;
        const { error: gravarErr } = await admin
          .from("clients")
          .update({ stripe_customer_id: customerId })
          .eq("id", client.id);
        // sem o vínculo gravado, o cartão salvo depois ficaria sem dono no
        // banco (e a próxima tentativa criaria outro customer): não segue
        if (gravarErr) {
          logger.error("[revenue-charges] customer criado na Stripe e NÃO gravado", {
            clientId: client.id,
            customerId,
          });
          return { error: "Não deu para salvar o cadastro do cliente. Tente de novo." } as const;
        }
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
      .select("shop_id, stripe_customer_id")
      .eq("id", data.clientId)
      .maybeSingle();
    if (cErr || !client) return { error: "cliente não encontrado" } as const;
    // dinheiro: só a dona ou a gerência grava o cartão (correção 2c)
    const recusa = await recusaSemGerencia(context.supabase, client.shop_id, context.userId);
    if (recusa) return recusa;

    // o cartão tem de ser DESTE cliente (customer dele na Stripe, no ambiente do
    // deploy): sem isso, um id de cartão de outro cliente viraria cobrança
    // (achado do Codex, correção 2c)
    if (!client.stripe_customer_id) {
      return { error: "cliente sem cadastro na Stripe (cadastre o cartão de novo)" } as const;
    }
    const s = await stripeDoDeploy();
    if (!s.ok) return { error: s.error } as const;
    let donoDoCartao: string | null;
    try {
      // o customer gravado também tem de ser DESTE cliente (como no cadastro e
      // na cobrança)
      if (
        !(await customerDoCliente(s.stripe, client.stripe_customer_id, {
          id: data.clientId,
          shop_id: client.shop_id,
        }))
      ) {
        return {
          error: "O cadastro deste cliente na Stripe não confere. Avise o suporte.",
          codigo: "CADASTRO_NAO_CONFERE",
        } as const;
      }
      const pm = await s.stripe.paymentMethods.retrieve(data.paymentMethodId);
      donoDoCartao = typeof pm.customer === "string" ? pm.customer : (pm.customer?.id ?? null);
    } catch (e) {
      return { error: s.getStripeErrorMessage(e) } as const;
    }
    if (donoDoCartao !== client.stripe_customer_id) {
      logger.error("[revenue-charges] cartão não é do cliente (não grava)", {
        clientId: data.clientId,
      });
      return {
        error: "este cartão não pertence a este cliente",
        codigo: "CARTAO_DE_OUTRO",
      } as const;
    }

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

    // dinheiro: cobrar o cartão de um cliente ausente é da dona ou da gerência,
    // não da recepção nem do profissional (correção 2c)
    const recusa = await recusaSemGerencia(context.supabase, evt.shop_id, context.userId);
    if (recusa) return recusa;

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

    // MESMA loja (achado do Codex, correção 2c): o evento pode ser gravado pela
    // dona e as chaves estrangeiras são independentes; sem este filtro, um
    // evento da loja A apontando para um cliente da loja B cobraria o cartão
    // salvo de quem não é cliente dela.
    if (!evt.client_id) return { error: "evento sem cliente" } as const;
    const { data: client } = await admin
      .from("clients")
      .select("id, name, phone, stripe_customer_id, default_payment_method_id")
      .eq("id", evt.client_id)
      .eq("shop_id", evt.shop_id)
      .maybeSingle();
    if (!client) {
      logger.error("[revenue-charges] evento aponta cliente de outra loja (não cobra)", {
        eventId: evt.id,
      });
      return { error: "cliente não pertence a esta loja", codigo: "OUTRA_LOJA" } as const;
    }
    if (evt.appointment_id) {
      const { data: apt } = await admin
        .from("appointments")
        .select("shop_id, client_id")
        .eq("id", evt.appointment_id)
        .maybeSingle();
      if (!apt || apt.shop_id !== evt.shop_id || apt.client_id !== evt.client_id) {
        logger.error("[revenue-charges] agendamento do evento não bate com loja/cliente", {
          eventId: evt.id,
        });
        return { error: "agendamento não pertence a esta loja", codigo: "OUTRA_LOJA" } as const;
      }
    }

    if (!client.stripe_customer_id || !client.default_payment_method_id) {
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

    /*
     * RESERVA ATÔMICA antes de falar com a Stripe (correção 2c, achado do
     * Codex): dois pedidos ao mesmo tempo liam o evento sem 'paid' e os dois
     * cobravam. Agora só um consegue passar o evento de registered/failed para
     * 'pending' (a "trava"); o outro não cobra.
     */
    // falta 'failed' que já tem um PaymentIntent: ele precisa estar recusado de
    // vez na Stripe antes de tentar de novo (um PI ainda em andamento poderia
    // virar cobrança e a nova tentativa cobraria duas vezes)
    if (evt.charge_status === "failed" && evt.stripe_payment_intent_id) {
      try {
        const anterior = await stripe.paymentIntents.retrieve(evt.stripe_payment_intent_id);
        if (anterior.status !== "requires_payment_method" && anterior.status !== "canceled") {
          return {
            error: `A tentativa anterior (${anterior.id}) está com status ${anterior.status} na Stripe. Confira antes de cobrar de novo.`,
            codigo: "COBRANCA_ANTERIOR_EM_ABERTO",
          } as const;
        }
      } catch (e) {
        return {
          error: `Não deu para conferir a tentativa anterior: ${getStripeErrorMessage(e)}`,
          codigo: "TENTAR_DE_NOVO",
        } as const;
      }
    }

    // chave da tentativa, gerada ANTES e gravada na marca do evento: se o
    // resultado ficar incerto, a conferência na Stripe tem por onde começar
    const chaveDaTentativa = `brizu-falta-${evt.id}-${globalThis.crypto.randomUUID()}`;
    const tomarQuery = admin
      .from("barber_no_show_events")
      // limpa o PaymentIntent da tentativa anterior: o estado passa a ser só
      // desta tentativa (um "incerto" não pode apontar um PI antigo)
      // a marca já sai na reserva: se o processo cair antes da Stripe responder,
      // o 'pending' nunca fica sem rastro para a conferência
      .update({
        charge_status: "pending",
        stripe_error: `cobrança iniciada em ${new Date().toISOString()} (chave ${chaveDaTentativa}); se ficar parada, conferir na Stripe`,
        stripe_payment_intent_id: null,
      })
      .eq("id", evt.id)
      .in("charge_status", ["registered", "failed"])
      // compara-e-troca: só reserva se valor, loja, cliente e agendamento são
      // os MESMOS que foram lidos e conferidos acima (edição no meio = não cobra)
      .eq("charge_amount", evt.charge_amount)
      .eq("shop_id", evt.shop_id)
      .eq("client_id", evt.client_id);
    const reserva = await (
      evt.appointment_id
        ? tomarQuery.eq("appointment_id", evt.appointment_id)
        : tomarQuery.is("appointment_id", null)
    ).select("id");
    const { data: tomado, error: tomarErr } = reserva;
    if (tomarErr) return { error: "Não deu para iniciar a cobrança. Tente de novo." } as const;
    if (!tomado?.length) {
      return {
        error:
          "Esta falta mudou, já está sendo cobrada ou já foi cobrada. Atualize a lista e confira.",
        codigo: "COBRANCA_EM_ANDAMENTO",
      } as const;
    }

    /*
     * Com o evento reservado, relê o cliente e confere na Stripe que o customer
     * é deste cliente/loja e que o cartão é desse customer (achado do Codex):
     * a cobrança usa só o que foi conferido agora, não o que foi lido antes.
     * Não confere = não cobra; o evento volta para 'failed' com o motivo.
     */
    const naoConfere = async (motivo: string) => {
      await admin
        .from("barber_no_show_events")
        .update({ charge_status: "failed", stripe_error: motivo })
        .eq("id", evt.id);
      return { error: motivo, codigo: "CADASTRO_NAO_CONFERE" } as const;
    };
    const { data: atual } = await admin
      .from("clients")
      .select("id, shop_id, stripe_customer_id, default_payment_method_id")
      .eq("id", evt.client_id)
      .eq("shop_id", evt.shop_id)
      .maybeSingle();
    if (!atual?.stripe_customer_id || !atual.default_payment_method_id) {
      return naoConfere("cliente sem cartão cadastrado");
    }
    // o agendamento também é relido depois da reserva (achado do Codex): se ele
    // passou a ser de outra loja ou de outro cliente, não cobra
    if (evt.appointment_id) {
      const { data: aptAgora } = await admin
        .from("appointments")
        .select("shop_id, client_id")
        .eq("id", evt.appointment_id)
        .maybeSingle();
      if (!aptAgora || aptAgora.shop_id !== evt.shop_id || aptAgora.client_id !== evt.client_id) {
        return naoConfere("o agendamento desta falta não é mais deste cliente nesta loja");
      }
    }
    try {
      if (!(await customerDoCliente(stripe, atual.stripe_customer_id, atual))) {
        return naoConfere("o cadastro do cliente na Stripe não confere");
      }
      const pm = await stripe.paymentMethods.retrieve(atual.default_payment_method_id);
      const donoDoCartao =
        typeof pm.customer === "string" ? pm.customer : (pm.customer?.id ?? null);
      if (donoDoCartao !== atual.stripe_customer_id) {
        return naoConfere("o cartão salvo não pertence a este cliente");
      }
    } catch (e) {
      // nada foi cobrado: só a leitura falhou
      return naoConfere(`não deu para conferir o cartão: ${getStripeErrorMessage(e)}`);
    }

    let pi: Awaited<ReturnType<typeof stripe.paymentIntents.create>>;
    try {
      pi = await stripe.paymentIntents.create(
        {
          amount: amountCents,
          currency: "brl",
          customer: atual.stripe_customer_id,
          payment_method: atual.default_payment_method_id,
          off_session: true,
          confirm: true,
          description: `Brizu — Cobrança de falta (${evt.id})`,
          metadata: {
            dz23_event_id: evt.id,
            dz23_shop_id: evt.shop_id,
            dz23_client_id: evt.client_id ?? "",
          },
        },
        // uma chave por tentativa: a repetição automática da mesma chamada não
        // cria outro PaymentIntent
        { idempotencyKey: chaveDaTentativa },
      );
    } catch (e) {
      const msg = getStripeErrorMessage(e);
      // recusa DEFINITIVA (nada foi cobrado): cartão recusado, pedido inválido
      // (4xx, ex.: cliente/cartão inexistente na Stripe), credencial recusada ou
      // limite (429, a Stripe não processou). Libera nova tentativa.
      const erro = e as { type?: string; statusCode?: number };
      const definitiva =
        erro.type === "StripeCardError" ||
        erro.type === "StripeInvalidRequestError" ||
        erro.type === "StripeAuthenticationError" ||
        erro.type === "StripePermissionError" ||
        erro.type === "StripeRateLimitError" ||
        (typeof erro.statusCode === "number" && erro.statusCode >= 400 && erro.statusCode < 500);
      if (definitiva) {
        // libera a nova tentativa; a gravação é conferida (e repetida uma vez):
        // se falhar, o evento ficaria 'pending' sem cobrança nenhuma
        const liberar = () =>
          admin
            .from("barber_no_show_events")
            .update({ charge_status: "failed", stripe_error: msg })
            .eq("id", evt.id);
        let { error: liberarErr } = await liberar();
        if (liberarErr) ({ error: liberarErr } = await liberar());
        if (liberarErr) {
          logger.error("[revenue-charges] recusa definitiva sem liberar o evento (fica pending)", {
            eventId: evt.id,
          });
          return {
            error: `${msg} Nada foi cobrado, mas a falta ficou travada: avise o suporte para liberar.`,
            codigo: "LIBERACAO_PENDENTE",
          } as const;
        }
        return { error: msg } as const;
      }
      // resultado INCERTO (rede, 5xx, erro da API sem status, resposta
      // perdida): a cobrança pode ter
      // acontecido. Fica 'pending' (ninguém cobra de novo sozinho) até conferir
      // na Stripe — nunca vira cobrança nova automática.
      logger.error("[revenue-charges] cobrança de falta com resultado incerto", {
        eventId: evt.id,
        type: (e as { type?: string }).type,
      });
      await admin
        .from("barber_no_show_events")
        .update({
          stripe_error: `resultado incerto, conferir na Stripe (chave ${chaveDaTentativa}): ${msg}`,
        })
        .eq("id", evt.id);
      return {
        error: "Não deu para confirmar a cobrança. Confira na Stripe antes de tentar de novo.",
        codigo: "COBRANCA_INCERTA",
      } as const;
    }

    {
      const succeeded = pi.status === "succeeded";
      // só RECUSA DEFINITIVA libera nova tentativa ('failed'). Status que ainda
      // pode virar cobrança (processing, requires_action...) fica 'pending' com
      // o PaymentIntent gravado: tentar de novo agora poderia cobrar duas vezes
      // (achado do Codex, correção 2c).
      const recusaDefinitiva = pi.status === "requires_payment_method" || pi.status === "canceled";
      const { error: evtUpdErr } = await admin
        .from("barber_no_show_events")
        .update({
          stripe_payment_intent_id: pi.id,
          charge_status: succeeded ? "paid" : recusaDefinitiva ? "failed" : "pending",
          charged_at: succeeded ? new Date().toISOString() : null,
          stripe_error: succeeded
            ? null
            : recusaDefinitiva
              ? `status=${pi.status}`
              : `status=${pi.status}, conferir na Stripe antes de tentar de novo`,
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
        // segunda tentativa, mínima: deixa o PaymentIntent e a marca de
        // conferência no evento (que segue 'pending': ninguém cobra de novo).
        // Sem isso a conferência manual não teria por onde começar.
        await admin
          .from("barber_no_show_events")
          .update({
            stripe_payment_intent_id: pi.id,
            stripe_error: `cobrado na Stripe (status=${pi.status}); gravação falhou: conferir`,
          })
          .eq("id", evt.id);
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
        let receitaLancada = false;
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
          } else {
            receitaLancada = true;
          }
        }
        // cobrado e sem lançamento no razão: marca no PRÓPRIO evento (não só
        // no log), para a conferência achar; a cobrança não se desfaz
        if (!receitaLancada) {
          await admin
            .from("barber_no_show_events")
            .update({
              stripe_error: `receita não lançada no razão (${pi.id}): lançar manualmente`,
            })
            .eq("id", evt.id);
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

        return {
          ok: true,
          paymentIntentId: pi.id,
          amountCents,
          financeiroPendente: !receitaLancada,
        } as const;
      }

      return { error: `Stripe status=${pi.status}`, paymentIntentId: pi.id } as const;
    }
    // (sem catch aqui: falha ao GRAVAR depois da cobrança sobe como erro e o
    // evento fica 'pending' — antes um catch marcava 'failed' e liberava cobrar
    // de novo uma falta já cobrada)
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
