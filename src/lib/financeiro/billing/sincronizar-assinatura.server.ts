/**
 * Leva para o banco o que a Stripe diz de uma assinatura do Brizu: o acesso do estabelecimento e o espelho dela.
 * Usado pelo webhook e pela conferência diária.
 */
import type Stripe from "stripe";
import { logger } from "@/lib/infra/logger";
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import type { Database } from "@/integrations/supabase/types";
import type { StripeEnv } from "@/lib/financeiro/stripe.server";
import {
  updateSubscriptionState,
  type SubscriptionStatus,
} from "@/lib/financeiro/billing/subscription-state.server";
import { assinaturaDeQuemSaiu } from "@/lib/financeiro/billing/encerrar-cobranca-anterior.server";
import { resolveStripePrice } from "@/lib/financeiro/billing/catalog";
import {
  avaliarPagamentos,
  ehProporcional,
  pagamentoDesfeito,
  type PagamentoDesfeito,
  type PerdaAnterior,
} from "@/lib/financeiro/billing/pagamento-desfeito.server";
import {
  confirmarCancelada,
  encerrarRegistros,
  marcarCancelamento,
  registrarPagamentoDesfeito,
  registrarPerdaAnterior,
  temPagamentoDesfeito,
} from "@/lib/financeiro/billing/aviso-pagamento-desfeito.server";

type TablesInsert<T extends keyof Database["public"]["Tables"]> =
  Database["public"]["Tables"][T]["Insert"];

function resolvePriceId(item: Stripe.SubscriptionItem | undefined): string | undefined {
  const price = item?.price;
  if (!price) return undefined;
  return price.lookup_key ?? price.metadata?.lovable_external_id ?? price.id;
}

type SubscriptionPeriodLegacy = {
  current_period_start?: number | null;
  current_period_end?: number | null;
};

function getPeriod(sub: Stripe.Subscription, item: Stripe.SubscriptionItem | undefined) {
  const subLegacy = sub as unknown as SubscriptionPeriodLegacy;
  const itemLegacy = item as unknown as SubscriptionPeriodLegacy | undefined;
  return {
    periodStart: itemLegacy?.current_period_start ?? subLegacy.current_period_start ?? null,
    periodEnd: itemLegacy?.current_period_end ?? subLegacy.current_period_end ?? null,
  };
}

/** Início do período cobrado pela última fatura, se ela está em aberto (não paga). */
function inicioDaFaturaEmAberto(sub: Stripe.Subscription): number | null {
  const fatura = sub.latest_invoice as
    | (Stripe.Invoice & {
        lines?: { data?: { proration?: boolean; period?: { start?: number | null } }[] };
      })
    | string
    | null
    | undefined;
  if (!fatura || typeof fatura === "string" || fatura.status !== "open") return null;
  // só as linhas da renovação (proração de troca de plano começa no meio do
  // período corrente e puxaria o vencimento para o passado)
  const inicios = (fatura.lines?.data ?? [])
    .filter((l) => !ehProporcional(l))
    .map((l) => l.period?.start ?? null)
    .filter((v): v is number => typeof v === "number");
  return inicios.length ? Math.max(...inicios) : null;
}

type Desfecho = {
  /** o acesso foi gravado sem plano em dia: vale conferir de novo se o pagamento acabou de entrar */
  rebaixou: boolean;
  /** o dinheiro voltou de vez: a assinatura desta cobrança tem de acabar na Stripe */
  cancelarPor?: PagamentoDesfeito;
  /** contestações perdidas de períodos anteriores: ficam registradas, sem mexer no plano */
  perdas?: PerdaAnterior[];
  shopId?: string;
};

const NADA: Desfecho = { rebaixou: false };

const daAcesso = (s: Stripe.Subscription.Status) =>
  s === "active" || s === "trialing" || s === "past_due";

async function syncSubscription(
  sub: Stripe.Subscription,
  env: StripeEnv,
  eventId: string,
  consultadoEm: string,
  stripeClient: Stripe,
): Promise<Desfecho> {
  // 1. Sem deduplicação por event_id: o estado vem da consulta ATUAL à Stripe e
  // a gravação é versionada (brizu_gravar_estado_assinatura), então reprocessar
  // um evento é inofensivo. Pular eventos já vistos impedia a nova tentativa da
  // Stripe de completar um processamento que falhou no meio (ex.: auditoria).

  const item = sub.items?.data?.[0];
  const { periodStart, periodEnd } = getPeriod(sub, item);
  const priceId = resolvePriceId(item) ?? "";
  // Tier e ciclo pelo MESMO resolvedor (price_id do catálogo ou lookup_key no
  // formato do código do plano). Antes, o tier vinha do prefixo do lookup_key e o
  // ciclo só do price_id: com lookup_key, o semestral virava mensal; e preço
  // desconhecido virava "starter" calado. Agora preço fora do catálogo não mexe
  // no plano da loja (falha fechada, com log para conferir).
  const plano = resolveStripePrice(item?.price ?? null);
  const concederia = sub.status === "active" || sub.status === "trialing";
  const { desfeito, perdas } = daAcesso(sub.status)
    ? await avaliarPagamentos(stripeClient, sub)
    : { desfeito: null, perdas: [] };
  if (!plano && concederia) {
    // conceder acesso exige plano conhecido: falha recuperável (não-2xx, a Stripe
    // reenvia por até 3 dias) enquanto o catálogo é corrigido; nada é gravado
    logger.error("[webhook/stripe] preço fora do catálogo: evento recusado para nova tentativa", {
      subscription: sub.id,
      priceId,
    });
    throw new Error("stripe_webhook_preco_fora_do_catalogo");
  }
  if (!plano) {
    // cancelamento, atraso e afins SEMPRE sincronizam (senão a loja seguiria com
    // acesso pago depois de cancelar); o rótulo do plano não libera nada nesses estados
    logger.warn("[webhook/stripe] preço fora do catálogo: sincronizando só a perda de acesso", {
      subscription: sub.id,
      priceId,
    });
  }
  // sem plano conhecido, o rótulo NÃO é inventado: na gravação (abaixo) vale o
  // plano e o ciclo que a loja já tem (lidos depois de resolver a loja)
  let planTier = plano?.tier ?? null;
  let stateCycle = plano?.cycle ?? null;

  // 2. Resolve a loja. O checkout grava `shop_id` na metadata (stripe-checkout e
  // quest/billing); `shopId` fica aceito por compatibilidade. Sem nenhum dos
  // dois, só pelo dono — e só se ele tiver UMA loja (ambíguo não sincroniza).
  let metaUserId: string | undefined = sub.metadata?.userId || undefined;
  if (!metaUserId) {
    // sem quem contratou na metadata, vale quem o espelho já registrou: a assinatura não passa para a dona do momento
    const { data: gravada, error: erroGravada } = await supabaseAdmin
      .from("stripe_subscriptions")
      .select("user_id")
      .eq("stripe_subscription_id", sub.id)
      .maybeSingle();
    if (erroGravada) throw new Error("stripe_webhook_espelho_indisponivel");
    metaUserId = gravada?.user_id ?? undefined;
  }
  let shopId: string | undefined = sub.metadata?.shop_id || sub.metadata?.shopId || undefined;
  let dono: string | undefined;
  if (shopId) {
    const { data: loja, error: erroLoja } = await supabaseAdmin
      .from("shops")
      .select("owner_id")
      .eq("id", shopId)
      .maybeSingle();
    if (erroLoja) throw new Error("stripe_webhook_loja_indisponivel");
    dono = (loja as { owner_id?: string | null } | null)?.owner_id ?? undefined;
    if (!loja) {
      // metadata aponta loja inexistente: nada é gravado (nem espelho sem dono)
      logger.error("[webhook/stripe] loja da metadata não existe — evento ignorado", {
        subscription: sub.id,
      });
      return NADA;
    } else if (metaUserId && dono && metaUserId !== dono) {
      // a assinatura é de outra pessoa: não mexe na loja de ninguém. Se for de quem deixou de ser a dona, a cobrança
      // dela volta para a fila de encerramento
      if (
        !(await assinaturaDeQuemSaiu(sub, {
          shopId,
          anterior: metaUserId,
          ambiente: env,
          consultadoEm,
        }))
      ) {
        logger.error(
          "[webhook/stripe] loja da metadata não pertence ao usuário — evento ignorado",
          { subscription: sub.id },
        );
        return NADA;
      }
      // o período que ela pagou segue valendo para a nova dona, menos quando o dinheiro voltou para quem saiu
      if (!desfeito && !(await caiuPorPagamentoDesfeito(shopId, sub))) {
        return { rebaixou: false, perdas, shopId };
      }
    }
  } else if (metaUserId) {
    const { data: lojas, error: erroLojas } = await supabaseAdmin
      .from("shops")
      .select("id")
      .eq("owner_id", metaUserId)
      .limit(50);
    if (erroLojas) throw new Error("stripe_webhook_loja_indisponivel");
    const lista = (lojas ?? []) as { id: string }[];
    if (lista.length === 1) {
      shopId = lista[0].id;
      dono = metaUserId;
    } else if (lista.length > 1) {
      const { data: espelho, error: erroEspelho } = await supabaseAdmin
        .from("stripe_subscriptions")
        .select("shop_id")
        .eq("stripe_subscription_id", sub.id)
        .maybeSingle();
      if (erroEspelho) throw new Error("stripe_webhook_espelho_indisponivel");
      const ligada = (espelho as { shop_id?: string | null } | null)?.shop_id ?? undefined;
      if (ligada && lista.some((l) => l.id === ligada)) {
        shopId = ligada;
        dono = metaUserId;
      } else {
        logger.error("[webhook/stripe] dono com várias lojas e assinatura sem shop_id", {
          subscription: sub.id,
        });
      }
    }
  }

  // 3. Espelho stripe_subscriptions (user_id é NOT NULL: sem userId na
  // metadata, usa o dono da loja). Registra SEMPRE o que a Stripe diz, mesmo
  // quando a loja não muda; o banco ignora a consulta mais velha que a gravada.
  const userId = metaUserId || dono;
  const cancelarPor = desfeito && desfeito.motivo !== "contestacao_aberta" ? desfeito : undefined;
  const gravarEspelho = async () => {
    if (!userId) {
      logger.error(`[webhook/stripe] assinatura ${sub.id} sem loja nem dono — espelho não gravado`);
      return;
    }
    const insertData: TablesInsert<"stripe_subscriptions"> = {
      shop_id: shopId || null,
      user_id: userId,
      stripe_subscription_id: sub.id,
      stripe_customer_id:
        typeof sub.customer === "string" ? sub.customer : (sub.customer?.id ?? ""),
      product_id: (typeof item?.price?.product === "string" ? item.price.product : null) ?? "",
      price_id: plano?.identificador ?? priceId,
      // sem pagamento que valha: enquanto for diferente do que a Stripe diz, a conferência diária volta a olhar
      status: desfeito ? "unpaid" : sub.status,
      current_period_start: periodStart ? new Date(periodStart * 1000).toISOString() : null,
      current_period_end: periodEnd ? new Date(periodEnd * 1000).toISOString() : null,
      cancel_at_period_end: sub.cancel_at_period_end || false,
      environment: env,
      event_id: eventId,
      consultado_em: consultadoEm,
      updated_at: new Date().toISOString(),
    };
    const { error: mirrorError } = await supabaseAdmin
      .from("stripe_subscriptions")
      .upsert(insertData, { onConflict: "stripe_subscription_id" });
    // Falha de espelho não pode passar em silêncio: é o que permite reconciliar
    // cobrança depois — erro devolvido à Stripe, que tenta de novo.
    if (mirrorError) {
      logger.error(`[webhook/stripe] falha ao espelhar ${sub.id}: ${mirrorError.message}`);
      throw new Error("stripe_webhook_espelho_falhou");
    }
  };

  if (!shopId) {
    await gravarEspelho();
    return { rebaixou: false, cancelarPor };
  }

  // 4. Estado da loja.
  // incomplete / incomplete_expired = o 1º pagamento nunca foi feito (checkout
  // abandonado): a loja continua como estava (ex.: no teste grátis de 30 dias).
  if (sub.status === "incomplete" || sub.status === "incomplete_expired") {
    logger.warn("[webhook/stripe] assinatura sem 1º pagamento: loja não alterada", {
      shopId,
      subscription: sub.id,
    });
    await gravarEspelho();
    return NADA;
  }

  // Só 'active' e 'trialing' da Stripe liberam o plano. Antes, qualquer outro
  // status (incomplete = 1º pagamento pendente, paused) caía em "active".
  let status: SubscriptionStatus;
  switch (sub.status) {
    case "active":
    case "trialing":
      // o banco só libera o plano pago com "active" (private.brizu_plano_acesso)
      status = "active";
      break;
    case "past_due":
      status = "past_due";
      break;
    case "canceled":
      status = "canceled";
      break;
    default:
      // unpaid, paused e qualquer status novo: sem pagamento
      status = "unpaid";
  }
  if (desfeito) status = "unpaid";

  // Assinatura antiga da mesma loja (ex.: trocou de plano e a velha foi
  // cancelada): não rebaixa a loja se OUTRA assinatura dela está em dia —
  // confirmada na Stripe (o espelho pode estar velho), uma a uma.
  // Também vale para assinatura ATIVA: na troca de plano (Starter -> Pro) a
  // antiga pode seguir ativa um tempo; um evento dela não pode devolver a loja ao
  // plano/vencimento antigos. Entre duas em dia, vale a mais recente (created).
  // Candidatas: as assinaturas EM DIA do mesmo cliente direto na Stripe (o
  // espelho pode estar vazio ou velho numa entrega fora de ordem) que são desta
  // loja, mais as que o espelho liga à loja (outro cliente Stripe).
  {
    const candidatas = new Map<string, Stripe.Subscription | null>();
    const clienteId = typeof sub.customer === "string" ? sub.customer : sub.customer?.id;
    if (clienteId) {
      // só as em dia (ativas e em teste): canceladas antigas não pesam no webhook
      for (const situacao of ["active", "trialing"] as const) {
        for await (const s of stripeClient.subscriptions.list({
          customer: clienteId,
          status: situacao,
          limit: 100,
        })) {
          const lojaDela = s.metadata?.shop_id || s.metadata?.shopId;
          if (s.id !== sub.id && !!lojaDela && lojaDela === shopId) candidatas.set(s.id, s);
        }
      }
    }
    const { data: outras, error: erroOutras } = await supabaseAdmin
      .from("stripe_subscriptions")
      .select("stripe_subscription_id")
      .eq("shop_id", shopId)
      .neq("stripe_subscription_id", sub.id)
      // do espelho só as que constam em dia (a Stripe já cobre o espelho velho)
      .in("status", ["active", "trialing"])
      .eq("environment", env);
    if (erroOutras) throw new Error("stripe_webhook_assinaturas_indisponiveis");
    for (const o of (outras ?? []) as { stripe_subscription_id: string }[]) {
      if (!candidatas.has(o.stripe_subscription_id)) candidatas.set(o.stripe_subscription_id, null);
    }
    for (const [outraId, jaLida] of candidatas) {
      let atualOutra: Stripe.Subscription;
      if (jaLida) {
        atualOutra = jaLida;
      } else {
        try {
          atualOutra = await stripeClient.subscriptions.retrieve(outraId);
        } catch (e) {
          // assinatura apagada na Stripe não conta; outra falha: a Stripe reenvia
          if ((e as { code?: string }).code === "resource_missing") continue;
          throw e;
        }
      }
      const outraEmDia =
        ["active", "trialing"].includes(atualOutra.status) &&
        !(await pagamentoDesfeito(stripeClient, atualOutra));
      // esta não está em dia: qualquer outra em dia prevalece; esta está em dia:
      // só prevalece outra em dia MAIS RECENTE
      const prevalece =
        outraEmDia && (status !== "active" || (atualOutra.created ?? 0) > (sub.created ?? 0));
      if (prevalece) {
        logger.warn("[webhook/stripe] assinatura antiga ignorada: a loja tem outra em dia", {
          shopId,
          subscription: sub.id,
        });
        await gravarEspelho();
        if (desfeito) {
          await registrarPagamentoDesfeito({
            shopId,
            assinatura: sub.id,
            desfeito,
            acessoCaiu: false,
          });
        }
        return { rebaixou: false, cancelarPor, perdas, shopId };
      }
    }
  }

  // Vencimento (base da carência de 3 dias) decidido e gravado de uma vez no
  // banco (public.brizu_gravar_estado_assinatura): no atraso conta do início
  // do período (o vencimento não pago) e nunca avança; nas demais situações é
  // o fim do período. `sub` é o estado ATUAL buscado na Stripe (ver
  // handleWebhook) e a versão recusa retrato mais velho que o gravado.
  if (planTier === null || stateCycle === null) {
    const { data: atual, error: erroAtual } = await supabaseAdmin
      .from("shops")
      .select("plan, plan_cycle")
      .eq("id", shopId)
      .maybeSingle();
    if (erroAtual) throw new Error("stripe_webhook_loja_indisponivel");
    const a = atual as { plan?: string | null; plan_cycle?: string | null } | null;
    const doBanco = resolveStripePrice(`${a?.plan ?? ""}_${a?.plan_cycle ?? ""}`);
    if (!doBanco) {
      // nem o plano gravado é reconhecível: não há rótulo seguro; nova tentativa
      throw new Error("stripe_webhook_preco_fora_do_catalogo");
    }
    planTier = doBanco.tier;
    stateCycle = doBanco.cycle;
  }
  const iso = (t: number | null) => (t ? new Date(t * 1000).toISOString() : null);
  const resultado = await updateSubscriptionState({
    shopId,
    status,
    plan: planTier,
    cycle: stateCycle,
    gateway: "stripe",
    expiresAt: null,
    atomico: {
      // atraso: início do período da fatura NÃO paga (pode ser futuro: falhou
      // antes do fim do período pago — nada é cortado antes); sem ela, o do período
      inicioPeriodo: iso(
        status === "past_due"
          ? // sem fatura em aberto não há período NÃO pago conhecido: o banco mantém
            // o vencimento gravado (nada pago é cortado)
            (() => {
              const fatura = inicioDaFaturaEmAberto(sub);
              return fatura == null ? null : Math.max(fatura, periodStart ?? 0);
            })()
          : periodStart,
      ),
      fimPeriodo: iso(periodEnd),
      // consultas simultâneas fora de ordem: o banco recusa a mais antiga
      versao: consultadoEm,
      // atraso/cancelamento da Stripe não apaga plano em dia pago por Pix
      // (vale também para 'trialing': teste da Stripe não cobra o cartão, então
      // não toma o lugar de um plano pago por outro gateway)
      ...(sub.status !== "active" || desfeito ? { rebaixarSoDaOrigem: "stripe" as const } : {}),
    },
    gatewaySubscriptionId: sub.id,
    metadata: { eventId, status: sub.status, ...(desfeito ? { motivo: desfeito.motivo } : {}) },
  });
  const pulou = (resultado as { skipped?: boolean }).skipped === true;
  if (pulou) {
    // o acesso não muda: ele vem da concessão da plataforma ou do Pix, ou a loja já tem estado mais novo
    logger.warn("[webhook/stripe] o aviso da Stripe não muda o acesso da loja", {
      shopId,
      subscription: sub.id,
      consultadoEm,
    });
  }
  await gravarEspelho();
  if (desfeito) {
    await registrarPagamentoDesfeito({ shopId, assinatura: sub.id, desfeito, acessoCaiu: !pulou });
  } else if (concederia) {
    await encerrarRegistros(sub.id);
  }
  return { rebaixou: status !== "active" && !desfeito, cancelarPor, perdas, shopId };
}

/** O estabelecimento está sem plano por causa de um pagamento desta assinatura que voltou a valer? */
async function caiuPorPagamentoDesfeito(
  shopId: string,
  sub: Stripe.Subscription,
): Promise<boolean> {
  if (!daAcesso(sub.status)) return false;
  const { data, error } = await supabaseAdmin
    .from("shops")
    .select("plan_status, plan_origem")
    .eq("id", shopId)
    .maybeSingle();
  if (error) throw new Error("stripe_webhook_loja_indisponivel");
  return (
    data?.plan_status === "unpaid" &&
    data.plan_origem === "stripe" &&
    (await temPagamentoDesfeito(sub.id))
  );
}

/** O banco segura o estabelecimento a cada escrita: a Stripe responde, ou a próxima rodada tenta. */
const ESCRITA = { timeout: 15_000, maxNetworkRetries: 0 } as const;

/**
 * Busca a assinatura na Stripe e grava o que ela diz AGORA. Nunca o retrato de um evento: eles chegam fora de ordem e
 * são reenviados, e assim reprocessar qualquer um é inofensivo. A versão é o instante em que a consulta começou, então
 * a mais nova vence. Se o dinheiro voltou de vez, cancela a assinatura e só grava "cancelada" depois de reler.
 */
export async function sincronizarAssinatura(
  id: string,
  env: StripeEnv,
  eventId: string,
  stripe: Stripe,
): Promise<void> {
  const ler = async () => {
    const consultadoEm = new Date().toISOString();
    // com a última fatura: no atraso, o vencimento é o início do período que ELA
    // cobra (a renovação pode falhar antes do fim do período já pago)
    const sub = await stripe.subscriptions.retrieve(id, { expand: ["latest_invoice"] });
    return { sub, consultadoEm };
  };
  const primeira = await ler();
  const r = await syncSubscription(primeira.sub, env, eventId, primeira.consultadoEm, stripe);
  if (primeira.sub.status === "canceled") await confirmarCancelada(id);
  if (r.shopId) {
    for (const perda of r.perdas ?? []) await registrarPerdaAnterior(r.shopId, id, perda);
  }
  if (r.cancelarPor) {
    try {
      await stripe.subscriptions.cancel(id, { prorate: false, invoice_now: false }, ESCRITA);
      const cancelada = await ler();
      if (cancelada.sub.status !== "canceled") throw new Error("cancelamento_nao_confirmado");
      await syncSubscription(cancelada.sub, env, eventId, cancelada.consultadoEm, stripe);
    } catch (e) {
      const { code, message, type } = e as { code?: string; message?: string; type?: string };
      // da Stripe vai só o código: a mensagem dela pode citar dado de quem paga
      const erro = type ? (code ?? type) : (message ?? "erro");
      logger.error("[assinatura] ALERTA: pagamento devolvido e assinatura ainda ativa na Stripe", {
        assinatura: id,
        erro,
      });
      if (r.shopId) await marcarCancelamento(id, r.cancelarPor, erro);
      throw new Error("stripe_cancelamento_pendente");
    }
    if (r.shopId) await marcarCancelamento(id, r.cancelarPor, null);
    return;
  }
  if (!r.rebaixou) return;
  // Rebaixou (atraso/cancelamento): confere de novo. Se nesse meio-tempo a
  // Stripe já confirmou o pagamento, grava o estado pago com versão nova —
  // fecha a janela de duas consultas sobrepostas.
  const deNovo = await ler();
  if (deNovo.sub.status === "active" || deNovo.sub.status === "trialing") {
    await syncSubscription(deNovo.sub, env, eventId, deNovo.consultadoEm, stripe);
  }
}
