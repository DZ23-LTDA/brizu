/**
 * O repasse que sai do estabelecimento por contestação perdida e o que volta para ele (20261124003396). Só a varredura
 * chama, uma por vez. Para cada movimento que o banco reservou:
 *  1. procura na Stripe pela marca do movimento: se já existe, só registra;
 *  2. pergunta ao banco se ainda vale (brizu_repasse_vai_sair);
 *  3. chama a Stripe e confirma com o que ela respondeu. O livro só muda aqui.
 * Sem resposta, nada é anotado: o passo 1 da próxima passada diz se o dinheiro se moveu. Recusa (400) prova que não.
 */
import type Stripe from "stripe";
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import type { Database } from "@/integrations/supabase/types";
import { alertar } from "@/lib/financeiro/cobranca-cliente-webhook.server";
import { recusaDaStripe } from "@/lib/financeiro/payments.server";
import { logger } from "@/lib/infra/logger";

export type StripeDoRepasse = Pick<Stripe, "paymentIntents" | "transfers" | "balance">;
type Movimento = Database["public"]["Functions"]["brizu_repasses_a_fazer"]["Returns"][number];

/** Por passada: cada movimento são até três chamadas à Stripe, e a varredura roda a cada minuto. */
const POR_PASSADA = 10;
const SEM_SALDO = new Set(["balance_insufficient", "insufficient_funds"]);

/** O gerador de tipos marca todo argumento como não nulo; estes aceitam NULL no SQL. */
const nuloNoSql = (v: number | null) => v as number;

async function chamar<T>(pedido: PromiseLike<{ data: T; error: { message: string } | null }>) {
  const { data, error } = await pedido;
  if (error) throw new Error(`REPASSE_GRAVACAO_FALHOU:${error.message}`);
  return data;
}

const marca = (m: Movimento) => ({ brizu_repasse: m.repasse_id });
/** A mesma chave repete a mesma resposta por 24 horas, inclusive a recusa: depois de uma recusa, ela muda. */
const chave = (m: Movimento) => ({ idempotencyKey: `brizu_repasse_${m.repasse_id}_${m.recusas}` });

const avisar = (m: Movimento, motivo: string, detalhe: Record<string, unknown> = {}) =>
  alertar({ id: m.repasse_id, type: "repasse" }, motivo, {
    detalhe: { contestacao: m.contestacao, estorno: m.estorno, valor: m.bruto_cents, ...detalhe },
  });

async function recusado(m: Movimento, motivo: "sem_saldo" | "recusado" | "taxa_a_conferir") {
  await chamar(
    supabaseAdmin.rpc("brizu_repasse_recusado", { _repasse_id: m.repasse_id, _motivo: motivo }),
  );
  await avisar(m, `repasse_${m.tipo}_${motivo}`);
}

const confirmar = (m: Movimento, stripeId: string, bruto: number, taxa: number | null) =>
  chamar(
    supabaseAdmin.rpc("brizu_repasse_feito", {
      _repasse_id: m.repasse_id,
      _stripe_id: stripeId,
      _bruto_cents: bruto,
      _taxa_cents: nuloNoSql(taxa),
    }),
  );

const aindaVale = (m: Movimento) =>
  chamar(supabaseAdmin.rpc("brizu_repasse_vai_sair", { _repasse_id: m.repasse_id }));

async function cobrancaNaStripe(stripe: StripeDoRepasse, m: Movimento) {
  const pi = await stripe.paymentIntents.retrieve(m.payment_intent, {
    expand: ["latest_charge.transfer", "latest_charge.application_fee"],
  });
  const cobranca = typeof pi.latest_charge === "object" ? pi.latest_charge : null;
  return {
    transferencia: typeof cobranca?.transfer === "object" ? cobranca.transfer : null,
    taxa: typeof cobranca?.application_fee === "object" ? cobranca.application_fee : null,
  };
}

async function tirar(stripe: StripeDoRepasse, m: Movimento): Promise<boolean> {
  const { transferencia: t } = await cobrancaNaStripe(stripe, m);
  if (t) {
    for await (const r of stripe.transfers.listReversals(t.id, { limit: 100 })) {
      if (r.metadata?.brizu_repasse === m.repasse_id) {
        await confirmar(m, r.id, r.amount, null);
        return true;
      }
    }
  }
  if (!(await aindaVale(m))) return false;
  // o que já foi revertido antes não sai de novo: a diferença fica com o Brizu, e uma pessoa confere
  const valor = Math.min(m.bruto_cents, t ? t.amount - t.amount_reversed : 0);
  if (!t || valor <= 0) {
    await chamar(
      supabaseAdmin.rpc("brizu_repasse_recusado", {
        _repasse_id: m.repasse_id,
        _motivo: "nada_a_reverter",
      }),
    );
    await avisar(m, "contestacao_alem_do_repasse", { faltou: m.bruto_cents });
    return false;
  }
  const feita = await stripe.transfers.createReversal(
    t.id,
    {
      amount: valor,
      ...((m.taxa_cents ?? 0) > 0 ? { refund_application_fee: true } : {}),
      metadata: marca(m),
    },
    chave(m),
  );
  await confirmar(m, feita.id, feita.amount, null);
  if (valor < m.bruto_cents)
    await avisar(m, "contestacao_alem_do_repasse", { faltou: m.bruto_cents - valor });
  return true;
}

async function devolver(stripe: StripeDoRepasse, m: Movimento): Promise<boolean> {
  const grupo = `brizu_repasse_${m.repasse_id}`;
  for await (const t of stripe.transfers.list({ transfer_group: grupo, limit: 100 })) {
    if (t.metadata?.brizu_repasse === m.repasse_id) {
      await confirmar(m, t.id, m.bruto_cents, m.bruto_cents - t.amount);
      return true;
    }
  }
  let taxa = m.taxa_cents;
  if (taxa === null) {
    // estorno do painel: quem o fez escolheu se a taxa voltava. Sem taxa devolvida, a conta é certa; com ela, não se
    // sabe quanto era deste
    if (((await cobrancaNaStripe(stripe, m)).taxa?.amount_refunded ?? 0) > 0) {
      await recusado(m, "taxa_a_conferir");
      return false;
    }
    taxa = 0;
  }
  if (!(await aindaVale(m))) return false;
  const feita = await stripe.transfers.create(
    {
      amount: m.bruto_cents - taxa,
      currency: "brl",
      destination: m.destino,
      transfer_group: grupo,
      metadata: marca(m),
    },
    chave(m),
  );
  await confirmar(m, feita.id, m.bruto_cents, taxa);
  return true;
}

async function lerSaldos(stripe: StripeDoRepasse, manter: () => Promise<boolean>) {
  let falhas = 0;
  const contas = await chamar(supabaseAdmin.rpc("brizu_saldos_a_ler", { _limite: POR_PASSADA }));
  for (const c of contas ?? []) {
    if (!(await manter())) break;
    let negativo: number | null = null;
    try {
      const s = await stripe.balance.retrieve({}, { stripeAccount: c.conta });
      const reais = [...s.available, ...s.pending].filter((x) => x.currency === "brl");
      negativo = Math.max(0, -reais.reduce((soma, x) => soma + x.amount, 0));
    } catch (e) {
      falhas++;
      logger.error("[repasse] saldo da conta não lido", undefined, {
        loja: c.loja_id,
        erro: (e as Error).message,
      });
    }
    await chamar(
      supabaseAdmin.rpc("brizu_gravar_saldo", {
        _shop_id: c.loja_id,
        _negativo_cents: nuloNoSql(negativo),
      }),
    );
  }
  return falhas;
}

/** Uma passada: os movimentos na hora, o saldo das contas mexidas e a guarda das conversas contestadas. */
export async function acertarRepasses(
  stripe: StripeDoRepasse,
  manter: () => Promise<boolean>,
): Promise<{ feitos: number; falhas: number }> {
  const r = { feitos: 0, falhas: 0 };
  const falhou = (passo: string, e: unknown, movimento?: string) => {
    r.falhas++;
    logger.error(`[repasse] ${passo}`, undefined, { movimento, erro: (e as Error).message });
  };

  try {
    const semFicha = await chamar(supabaseAdmin.rpc("brizu_segurar_conversas_contestadas"));
    for (const id of semFicha ?? [])
      await alertar({ id, type: "charge.dispute" }, "contestacao_sem_ficha", {});
  } catch (e) {
    falhou("conversas contestadas", e);
  }

  try {
    const fila = await chamar(
      supabaseAdmin.rpc("brizu_repasses_a_fazer", { _limite: POR_PASSADA }),
    );
    for (const m of fila ?? []) {
      if (!(await manter())) return r;
      try {
        if (await (m.tipo === "tirar" ? tirar : devolver)(stripe, m)) r.feitos++;
      } catch (e) {
        falhou("movimento não concluído", e, m.repasse_id);
        if (recusaDaStripe(e))
          await recusado(
            m,
            SEM_SALDO.has((e as { code?: string }).code ?? "") ? "sem_saldo" : "recusado",
          );
      }
    }
  } catch (e) {
    falhou("fila", e);
  }

  try {
    r.falhas += await lerSaldos(stripe, manter);
  } catch (e) {
    falhou("saldos", e);
  }
  return r;
}
