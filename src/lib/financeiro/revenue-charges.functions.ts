import { logger } from "@/lib/infra/logger";
import { OPERACIONAL } from "@/lib/atendimento/finalidade-do-envio";
import { avisoDeFaltaCobrada } from "@/lib/atendimento/mensagens-whatsapp";
import { MOTIVO_TELEFONE_FORA_DO_PADRAO, paraEnvioWhatsApp } from "@/lib/comum/phone";
// FASE 1 — Revenue Protection: cobrança real via Stripe + WhatsApp + auditoria
import { createServerFn } from "@tanstack/react-start";
import { mensagemParaONavegador } from "@/lib/infra/erro-para-o-navegador";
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
    await import("@/lib/financeiro/stripe.server");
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
 * Resposta da Stripe que PROVA que nada foi cobrado (lista explícita, achado do
 * Codex): cartão recusado, ou pedido inválido com 400/402/404. Todo o resto
 * (408, 409, 429, credencial, permissão, 5xx, rede, sem status) é incerto.
 */
function recusaQueProvaNadaCobrado(erro: { type?: string; statusCode?: number }): boolean {
  return (
    erro.type === "StripeCardError" ||
    (erro.type === "StripeInvalidRequestError" &&
      (erro.statusCode === 400 || erro.statusCode === 402 || erro.statusCode === 404))
  );
}

/**
 * A marca com que a falta chegou, se for a da LIBERAÇÃO pela conferência
 * ("conferido na Stripe em ... nada cobrado"): ela é preservada quando a nova
 * tentativa não chega à Stripe (achado do DeepSeek), para a reconferência das
 * liberadas continuar vigiando cobrança tardia da tentativa antiga.
 */
function marcaDeLiberacao(stripeError: string | null | undefined): string | null {
  return stripeError?.startsWith("conferido na Stripe em ") && stripeError.endsWith("nada cobrado")
    ? stripeError
    : null;
}

/** Com o plano vencido, a falta continua sendo registrada pela agenda; só a cobrança espera. */
export const FALTA_SEM_COBRANCA =
  "O plano precisa ser regularizado para cobrar no cartão. A falta pode ser registrada na agenda sem cobrar.";

/** Espera mínima para cobrar de novo uma falta 'failed' (ver chargeNoShowEvent). */
const ESPERA_PARA_COBRAR_DE_NOVO_MS = 60 * 60 * 1000;

/**
 * Regra ÚNICA para mexer no cartão salvo do cliente e cobrar falta (correção
 * 2c, decisão do orquestrador): dona ou gerência DAQUELA loja
 * (`brizu_gerencia_da_loja`: dona, membro owner/admin/manager; sem o super_admin
 * da plataforma). Recepção e profissional não. O banco segue a mesma regra
 * para as colunas de cartão de `clients` (migração 20261124001660). Erro na
 * conferência fecha.
 */
export const SO_GERENCIA =
  "Só a administração ou a gerência do estabelecimento pode cadastrar o cartão do cliente ou cobrar a falta.";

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
  return await import("../atendimento/whatsapp-hub.server");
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
          // só aqui se sabe qual é o cadastro: se ninguém o gravar na ficha, ele é apagado
          const { error: filaErr } = await admin.rpc("brizu_cadastro_da_stripe_nao_gravado", {
            _client_id: client.id,
            _shop_id: client.shop_id,
            _customer: customerId,
          });
          if (filaErr) {
            logger.error("[revenue-charges] customer não gravado ficou fora da fila de apagar", {
              clientId: client.id,
              customerId,
            });
          }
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
    if (error) return { error: mensagemParaONavegador(error) } as const;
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
        "id, shop_id, client_id, appointment_id, scheduled_at, charge_amount, charge_status, stripe_payment_intent_id, stripe_error, created_at, updated_at",
      )
      .eq("id", data.eventId)
      .single();
    if (eErr || !evt) return { error: "evento não encontrado" } as const;

    // dinheiro: cobrar o cartão de um cliente ausente é da dona ou da gerência,
    // não da recepção nem do profissional (correção 2c)
    const recusa = await recusaSemGerencia(context.supabase, evt.shop_id, context.userId);
    if (recusa) return recusa;
    const { planoEmDia, PLANO_SEM_CONFERIR } = await import("@/lib/loja/plano-em-dia.server");
    const emDia = await planoEmDia(evt.shop_id);
    if (emDia === "sem_conferir")
      return { error: PLANO_SEM_CONFERIR, codigo: "PLANO_SEM_CONFERIR" } as const;
    if (!emDia) return { error: FALTA_SEM_COBRANCA, codigo: "PLANO_VENCIDO" } as const;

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
      return {
        error: "cliente não pertence a este estabelecimento",
        codigo: "OUTRA_LOJA",
      } as const;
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
        return {
          error: "agendamento não pertence a este estabelecimento",
          codigo: "OUTRA_LOJA",
        } as const;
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
        // PaymentIntent gravado que não existe na Stripe (ponteiro órfão): não
        // trava a falta para sempre (achado do Codex); a busca de tentativas
        // abaixo (lista do customer + metadata) continua barrando cobrança dupla
        if ((e as { code?: string }).code !== "resource_missing") {
          return {
            error: `Não deu para conferir a tentativa anterior: ${getStripeErrorMessage(e)}`,
            codigo: "TENTAR_DE_NOVO",
          } as const;
        }
        logger.warn("[revenue-charges] PaymentIntent gravado não existe na Stripe", {
          eventId: evt.id,
        });
      }
    }
    // falta 'failed' sem PaymentIntent gravado (liberada pela conferência ou
    // por recusa): procura na Stripe QUALQUER tentativa desta falta que ainda
    // conte (paga ou viva). Uma cobrança que chegou depois da liberação não
    // pode virar cobrança dupla (achado do Codex).
    // nova tentativa de uma falta 'failed' só 1 hora depois da última mudança
    // (achado do Codex): a busca da Stripe pela metadata atrasa, e uma cobrança
    // tardia de outro customer só aparece por ela. updated_at vem do relógio do
    // banco (gatilho): mexer na falta só adia, nunca antecipa.
    if (evt.charge_status === "failed") {
      // decidido pelo relógio do BANCO (achado do Codex), e a reserva abaixo só
      // passa se a falta segue com o MESMO updated_at conferido aqui
      const { faltaParadaHa } = await import("@/lib/financeiro/cobranca-falta/conferencia.server");
      if (!(await faltaParadaHa(admin, evt.id, ESPERA_PARA_COBRAR_DE_NOVO_MS))) {
        return {
          error:
            "Aguarde 1 hora desde a última tentativa para cobrar de novo: a conferência na Stripe precisa desse tempo para não cobrar duas vezes.",
          codigo: "AGUARDAR_PARA_COBRAR",
        } as const;
      }
    }
    if (evt.charge_status === "failed") {
      try {
        const { tentativasQueContam, customersDaFalta } =
          await import("@/lib/financeiro/cobranca-falta/conferencia.server");
        const contam = await tentativasQueContam(
          stripe,
          evt,
          await customersDaFalta(admin, evt.id, client.stripe_customer_id),
        );
        if (contam.length > 0) {
          const ids = contam.map((x) => `${x.id} (${x.status})`).join(", ");
          // não cobra de novo E não deixa a falta sem saída (achado do
          // DeepSeek): volta para 'pending' com a tentativa achada, e a
          // conferência decide pela prova de vínculo (paga com a receita, ou
          // conferência manual se o vínculo não se provar)
          const achado = contam.find((x) => x.status === "succeeded") ?? contam[0];
          await admin
            .from("barber_no_show_events")
            .update({
              charge_status: "pending",
              stripe_payment_intent_id: achado.id,
              stripe_error: `reaberta antes de cobrar de novo: ${ids} já na Stripe; a conferência resolve`,
            })
            .eq("id", evt.id)
            .eq("charge_status", "failed")
            .eq("updated_at", evt.updated_at);
          return {
            error: `Já existe cobrança desta falta na Stripe: ${ids}. A falta voltou para conferência.`,
            codigo: "COBRANCA_ANTERIOR_EM_ABERTO",
          } as const;
        }
      } catch (e) {
        return {
          error: `Não deu para conferir as tentativas anteriores: ${getStripeErrorMessage(e)}`,
          codigo: "TENTAR_DE_NOVO",
        } as const;
      }
    }

    // chave da tentativa, gerada ANTES e gravada na marca do evento: se o
    // resultado ficar incerto, a conferência na Stripe tem por onde começar
    const chaveDaTentativa = `brizu-falta-${evt.id}-${globalThis.crypto.randomUUID()}`;
    // marca única desta reserva: a gravação final só vale se ela ainda estiver lá
    const marcaDaReserva = `cobrança iniciada em ${new Date().toISOString()} (chave ${chaveDaTentativa}); se ficar parada, conferir na Stripe`;
    const tomarQuery = admin
      .from("barber_no_show_events")
      // limpa o PaymentIntent da tentativa anterior: o estado passa a ser só
      // desta tentativa (um "incerto" não pode apontar um PI antigo)
      // a marca já sai na reserva: se o processo cair antes da Stripe responder,
      // o 'pending' nunca fica sem rastro para a conferência
      .update({
        charge_status: "pending",
        stripe_error: marcaDaReserva,
        stripe_payment_intent_id: null,
      })
      .eq("id", evt.id)
      .in("charge_status", ["registered", "failed"])
      // compara-e-troca: só reserva se valor, loja, cliente e agendamento são
      // os MESMOS que foram lidos e conferidos acima (edição no meio = não cobra)
      .eq("charge_amount", evt.charge_amount)
      .eq("shop_id", evt.shop_id)
      .eq("client_id", evt.client_id)
      // a falta não mudou desde a leitura (vale para a espera de 1 hora acima)
      .eq("updated_at", evt.updated_at);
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
      // compara-e-troca pela marca desta reserva
      await admin
        .from("barber_no_show_events")
        .update({
          charge_status: "failed",
          stripe_error: marcaDeLiberacao(evt.stripe_error) ?? motivo,
        })
        .eq("id", evt.id)
        .eq("charge_status", "pending")
        .eq("stripe_error", marcaDaReserva);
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
        return naoConfere(
          "o agendamento desta falta não é mais deste cliente neste estabelecimento",
        );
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
      // nada foi cobrado (o PaymentIntent nem foi criado). Recusa determinística
      // (4xx: customer/cartão inexistente) libera ('failed'); falha passageira
      // (rede, 5xx, 429, sem status) NÃO decide nada (achado do Codex): a falta
      // segue 'pending' e a conferência na Stripe a libera depois da carência.
      const erro = e as { type?: string; statusCode?: number };
      // a MESMA lista explícita da criação do PaymentIntent (achado do Codex)
      const deterministico = recusaQueProvaNadaCobrado(erro);
      if (deterministico) {
        return naoConfere(`não deu para conferir o cartão: ${getStripeErrorMessage(e)}`);
      }
      await admin
        .from("barber_no_show_events")
        .update({
          stripe_error: `pré-verificação do cartão sem resposta da Stripe (${getStripeErrorMessage(e)}); nada cobrado, a conferência libera`,
        })
        .eq("id", evt.id)
        .eq("charge_status", "pending")
        .eq("stripe_error", marcaDaReserva);
      return {
        error:
          "A Stripe não respondeu e nada foi cobrado. A conferência libera a falta em cerca de 15 minutos; a nova cobrança fica disponível 1 hora depois disso.",
        codigo: "TENTAR_DE_NOVO",
      } as const;
    }

    // registro DURÁVEL da tentativa antes da Stripe (achado do Codex): sem ele,
    // não cobra (a conferência e a trava contra cobrança dupla dependem dele)
    {
      const { error: tentErr } = await (
        admin as unknown as {
          from: (t: "brizu_tentativas_cobranca_falta") => {
            insert: (v: Record<string, string>) => PromiseLike<{ error: unknown }>;
          };
        }
      )
        .from("brizu_tentativas_cobranca_falta")
        .insert({
          event_id: evt.id,
          shop_id: evt.shop_id,
          customer_id: atual.stripe_customer_id,
          chave: chaveDaTentativa,
        });
      if (tentErr) {
        // nada foi cobrado: devolve a falta ao estado de antes da reserva
        await admin
          .from("barber_no_show_events")
          .update({
            charge_status: evt.charge_status,
            stripe_error:
              marcaDeLiberacao(evt.stripe_error) ??
              "não deu para registrar a tentativa; nada cobrado",
          })
          .eq("id", evt.id)
          .eq("charge_status", "pending")
          .eq("stripe_error", marcaDaReserva);
        return {
          error: "Não deu para registrar a cobrança. Nada foi cobrado; tente de novo.",
          codigo: "TENTAR_DE_NOVO",
        } as const;
      }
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
      // (4xx, ex.: cliente/cartão inexistente na Stripe) ou credencial recusada.
      // Libera nova tentativa. O 429 (limite) NÃO entra (achado do Codex): ele
      // não prova que nada foi criado; fica como resultado incerto e a
      // conferência decide.
      // Lista EXPLÍCITA do que prova "nada foi cobrado" (achado do Codex):
      // cartão recusado, ou pedido inválido com 400/402/404. Todo o resto
      // (408, 409, 429, credencial, permissão, 5xx, rede, sem status) é
      // resultado incerto: a falta segue 'pending' e a conferência decide.
      const erro = e as { type?: string; statusCode?: number };
      const definitiva = recusaQueProvaNadaCobrado(erro);
      if (definitiva) {
        // libera a nova tentativa; a gravação é conferida (e repetida uma vez):
        // se falhar, o evento ficaria 'pending' sem cobrança nenhuma
        // compara-e-troca pela reserva DESTA tentativa (achado do Codex): se a
        // conferência já resolveu a falta (paid, marca de revisão), não força
        // 'failed' por cima
        const liberar = () =>
          admin
            .from("barber_no_show_events")
            .update({ charge_status: "failed", stripe_error: msg })
            .eq("id", evt.id)
            .eq("charge_status", "pending")
            .eq("stripe_error", marcaDaReserva)
            .select("id");
        let { data: liberados, error: liberarErr } = await liberar();
        if (liberarErr) ({ data: liberados, error: liberarErr } = await liberar());
        if (!liberarErr && !liberados?.length) {
          logger.error("[revenue-charges] recusa da Stripe depois de a falta mudar (não libera)", {
            eventId: evt.id,
          });
          return {
            error: `${msg} A falta já tinha sido conferida; atualize a lista.`,
            codigo: "JA_CONFERIDA",
          } as const;
        }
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
        .eq("id", evt.id)
        // só se a falta segue como esta reserva a deixou (achado do Codex): a
        // conferência pode ter gravado 'paid' ou uma marca de revisão no meio
        .eq("charge_status", "pending")
        .eq("stripe_error", marcaDaReserva);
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
      // compara-e-troca: só grava se a falta segue 'pending' desta tentativa. Se
      // a conferência na Stripe (cron ou botão) já resolveu a falta, quem
      // resolveu lançou a receita; aqui não se lança de novo.
      // 'paid' sai junto com a marca "receita a lançar", que só é tirada depois
      // de a receita entrar no razão (se o processo cair no meio, o cron retoma)
      const { concluirReceitaDaFalta, marcaReceitaALancar, momentoDaCobranca } =
        await import("@/lib/financeiro/cobranca-falta/conferencia.server");
      // a mesma data que a conferência usaria: a do Charge na Stripe
      const cobradoEm = succeeded ? await momentoDaCobranca(stripe, pi) : null;
      const { data: gravados, error: evtUpdErr } = await admin
        .from("barber_no_show_events")
        .update({
          stripe_payment_intent_id: pi.id,
          charge_status: succeeded ? "paid" : recusaDefinitiva ? "failed" : "pending",
          charged_at: cobradoEm ? cobradoEm.toISOString() : null,
          stripe_error: succeeded
            ? marcaReceitaALancar(pi.id)
            : recusaDefinitiva
              ? `status=${pi.status}`
              : `status=${pi.status}, conferir na Stripe antes de tentar de novo`,
        })
        .eq("id", evt.id)
        .eq("charge_status", "pending")
        // compara-e-troca pela marca DESTA reserva (achado do DeepSeek): se a
        // conferência mexeu na falta no meio (marca de conferência manual,
        // cobrança dupla...), a gravação final não apaga o que ela achou
        .eq("stripe_error", marcaDaReserva)
        .select("id");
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
          .eq("id", evt.id)
          .eq("charge_status", "pending")
          .eq("stripe_error", marcaDaReserva);
        throw new Error(`NO_SHOW_STATE_PERSIST_FAILED:${evtUpdErr.message}`);
      }
      if (!gravados?.length) {
        // a conferência mexeu na falta, que segue 'pending': deixa ao menos o
        // PaymentIntent gravado (se faltava), sem tocar na marca dela
        await admin
          .from("barber_no_show_events")
          .update({ stripe_payment_intent_id: pi.id })
          .eq("id", evt.id)
          .eq("charge_status", "pending")
          .is("stripe_payment_intent_id", null);
        // a conferência chegou antes. Se ela LIBEROU a falta ('failed', sem
        // PaymentIntent) achando que nada foi cobrado, esta cobrança tardia
        // reabre a falta com o PaymentIntent: nunca fica órfã (achado do Codex)
        const { data: reaberta } = await admin
          .from("barber_no_show_events")
          .update({
            charge_status: "pending",
            stripe_payment_intent_id: pi.id,
            stripe_error: `cobrança chegou depois da conferência (${pi.id}, status=${pi.status}); conferir na Stripe`,
          })
          .eq("id", evt.id)
          .eq("charge_status", "failed")
          // só a falta que a CONFERÊNCIA liberou como "nada cobrado" (com ou sem
          // PaymentIntent recusado gravado); uma recusa da própria cobrança não
          .like("stripe_error", "conferido na Stripe em %nada cobrado")
          .select("id");
        if (reaberta?.length) {
          logger.error("[revenue-charges] cobrança tardia reabriu a falta liberada", {
            eventId: evt.id,
            paymentIntentId: pi.id,
          });
          return {
            error: "A cobrança chegou depois da conferência. A falta voltou para conferência.",
            codigo: "COBRANCA_TARDIA_EM_CONFERENCIA",
            paymentIntentId: pi.id,
          } as const;
        }
        // a conferência pagou a falta com OUTRO PaymentIntent e este também foi
        // confirmado: segunda cobrança (achado do DeepSeek). Nunca em silêncio:
        // log alto e marca de revisão no evento (sem apagar marca existente).
        if (succeeded) {
          const { data: atual, error: atualErr } = await admin
            .from("barber_no_show_events")
            .select("charge_status, stripe_payment_intent_id, stripe_error")
            .eq("id", evt.id)
            .maybeSingle();
          if (atualErr || !atual) {
            // cobrou e não dá para ver o estado: nunca "já conferida" às cegas
            logger.error("[revenue-charges] cobrou e não deu para ler a falta depois", {
              eventId: evt.id,
              paymentIntentId: pi.id,
            });
            return {
              error: `A cobrança ${pi.id} foi confirmada, mas não deu para conferir a falta. Confira na Stripe antes de qualquer ação.`,
              codigo: "CONFERIR_NA_STRIPE",
              paymentIntentId: pi.id,
            } as const;
          }
          if (atual.charge_status === "paid" && atual.stripe_payment_intent_id !== pi.id) {
            logger.error("[revenue-charges] SEGUNDA cobrança confirmada numa falta já paga", {
              eventId: evt.id,
              paymentIntentId: pi.id,
              pago: atual.stripe_payment_intent_id,
            });
            // ANEXA a revisão à marca que estiver lá (ex.: "receita a lançar"),
            // em compara-e-troca sobre o valor lido: nada se perde
            const revisao = `revisão manual: segunda cobrança ${pi.id} confirmada além de ${atual.stripe_payment_intent_id}; estornar a sobra e conferir manualmente`;
            const anexar = admin
              .from("barber_no_show_events")
              .update({
                stripe_error: atual.stripe_error ? `${atual.stripe_error} | ${revisao}` : revisao,
              })
              .eq("id", evt.id)
              .eq("charge_status", "paid");
            const { data: anexou } = await (
              atual.stripe_error
                ? anexar.eq("stripe_error", atual.stripe_error)
                : anexar.is("stripe_error", null)
            ).select("id");
            if (!anexou?.length) {
              logger.error("[revenue-charges] marca da cobrança dupla NÃO gravada (falta mudou)", {
                eventId: evt.id,
                paymentIntentId: pi.id,
              });
            }
            return {
              error: `Esta falta já tinha sido cobrada (${atual.stripe_payment_intent_id}) e a cobrança ${pi.id} também foi confirmada. Estorne a sobra na Stripe.`,
              codigo: "COBRANCA_DUPLA",
              paymentIntentId: pi.id,
            } as const;
          }
        }
        return {
          error: "Esta cobrança já foi conferida na Stripe. Atualize a lista.",
          codigo: "JA_CONFERIDA",
          paymentIntentId: pi.id,
        } as const;
      }

      if (succeeded) {
        // Receita cobrada e não lançada no razão = caixa que não bate. Não
        // desfaz a cobrança (ela já aconteceu), mas não pode sumir: marca no
        // PRÓPRIO evento (não só no log), para a conferência achar.
        const receitaLancada = await concluirReceitaDaFalta(admin, {
          shopId: evt.shop_id,
          amountCents,
          descricao: `Cobrança automática de falta — ${client.name}`,
          eventoId: evt.id,
          piId: pi.id,
          cobradoEm: cobradoEm ?? undefined,
        });

        // WhatsApp: a regra única do envio (F23, 20261124002390); ficha fora do
        // padrão não recebe e o motivo fica registrado
        const phone = paraEnvioWhatsApp(client.phone);
        if (!phone && client.phone) {
          logger.info("[revenue-charges] aviso de falta pulado", {
            eventoId: evt.id,
            motivo: MOTIVO_TELEFONE_FORA_DO_PADRAO,
          });
        }
        if (phone) {
          try {
            const hub = await loadHub();
            const text = avisoDeFaltaCobrada({
              nome: client.name,
              valor: amount,
              referencia: pi.id,
            });
            await hub.sendText({
              to: phone,
              text,
              shopId: evt.shop_id,
              externalId: `no-show-charge:${evt.id}`,
              finalidade: OPERACIONAL,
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

/**
 * Botão "Conferir na Stripe" (dona ou gerência): resolve uma falta 'pending'
 * pelo que a Stripe diz (src/lib/financeiro/cobranca-falta/conferencia.server.ts). Nunca
 * cobra; só lê a Stripe e grava 'paid' (com a receita) ou 'failed'.
 */
export const conferirFaltaNaStripe = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: { eventId: string }) => z.object({ eventId: z.string().uuid() }).parse(d))
  .handler(async ({ data, context }) => {
    const admin = await loadAdmin();
    const { data: evt, error } = await admin
      .from("barber_no_show_events")
      .select("id, shop_id")
      .eq("id", data.eventId)
      .maybeSingle();
    if (error) return { error: "Não deu para ler a falta. Tente de novo." } as const;
    if (!evt) return { error: "evento não encontrado" } as const;
    const recusa = await recusaSemGerencia(context.supabase, evt.shop_id, context.userId);
    if (recusa) return recusa;

    const s = await stripeDoDeploy();
    if (!s.ok) return { error: s.error } as const;
    const { conferirFalta } = await import("@/lib/financeiro/cobranca-falta/conferencia.server");
    const r = await conferirFalta({ admin, stripe: s.stripe }, evt.id);
    switch (r.desfecho) {
      case "pago":
        return {
          ok: true,
          mensagem: r.financeiroPendente
            ? "Cobrança confirmada na Stripe. A receita entra no financeiro automaticamente em alguns minutos: não lance à mão."
            : "Cobrança confirmada na Stripe e lançada no financeiro.",
          desfecho: r.desfecho,
        } as const;
      case "falhou":
        return {
          ok: true,
          mensagem: "Nada foi cobrado. A falta foi liberada para nova tentativa.",
          desfecho: r.desfecho,
        } as const;
      case "em_andamento":
        return {
          ok: true,
          mensagem: "A cobrança ainda está em andamento. Confira de novo em alguns minutos.",
          desfecho: r.desfecho,
        } as const;
      case "nao_pendente":
        return {
          ok: true,
          mensagem: "Esta falta não está mais em cobrança. Atualize a lista.",
          desfecho: r.desfecho,
        } as const;
      case "mudou":
        return { error: "A falta mudou durante a conferência. Atualize a lista." } as const;
      case "conferencia_manual":
        return {
          error: `Precisa de conferência manual: ${r.motivo}.`,
          codigo: "CONFERENCIA_MANUAL",
        } as const;
      case "erro":
        return { error: `Não deu para conferir agora: ${r.motivo}.` } as const;
    }
  });

/**
 * Faltas da loja em /admin/protecao: só a dona, e só o que a tela mostra. Os
 * identificadores da Stripe não saem do servidor (e, desde a 20261124003582, a
 * sessão da pessoa nem os lê em `clients`).
 */
export const listNoShowEvents = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: { shopId: string; limit?: number }) =>
    z.object({ shopId: z.string().uuid(), limit: z.number().int().max(200).optional() }).parse(d),
  )
  .handler(async ({ data, context }) => {
    const { exigirDonaDaLoja } = await import("@/lib/loja/dona-da-loja.server");
    await exigirDonaDaLoja(context.supabase, context.userId, data.shopId);
    const { data: rows, error } = await context.supabase
      .from("barber_no_show_events")
      .select(
        "id, scheduled_at, charge_amount, charge_status, stripe_error, charged_at, client:clients(name)",
      )
      .eq("shop_id", data.shopId)
      .order("created_at", { ascending: false })
      .limit(data.limit ?? 50);
    if (error) throw error;
    return rows ?? [];
  });
