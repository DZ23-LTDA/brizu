/**
 * Criação da sessão de checkout (cartão + Pix Automático) com a intenção
 * gravada no banco. Só servidor: usa o cliente administrativo do Supabase.
 * Regras e opções puras em ./pix-automatico.ts.
 *
 * Uma intenção por LOJA e ambiente (não por plano): no máximo uma sessão
 * aberta por loja. Dois checkouts simultâneos da mesma loja usam a mesma chave
 * de idempotência — a Stripe só deixa um criar a sessão. Trocar de plano no
 * meio expira a sessão aberta antes de abrir a nova.
 */
import type Stripe from "stripe";
import {
  erroDeTransporte,
  opcoesCartaoEPix,
  recusaDoPix,
  STRIPE_API_VERSION_PIX,
  type ResultadoCheckout,
} from "@/lib/financeiro/billing/pix-automatico";

/** Quem pede o checkout e de quê. */
type Intencao = {
  caminho: "app" | "api";
  loja: string;
  usuario: string;
  preco: string;
  ambiente: "live" | "sandbox";
};

type LinhaIntencao = {
  id: string;
  rodada: number;
  session_id: string | null;
  session_url: string | null;
};

/** Onde a intenção fica gravada (o banco; nos testes, um falso). */
type RepositorioIntencoes = {
  reservar(i: Intencao): Promise<LinhaIntencao>;
  novaRodada(id: string, rodadaAtual: number): Promise<LinhaIntencao>;
  /** true = gravou (1 linha); false = não confirmou (a sessão segue recuperável pela chave). */
  gravarSessao(id: string, rodada: number, sessionId: string, url: string): Promise<boolean>;
  /** Cliente Stripe que ESTA pessoa já tem nesta loja e ambiente, só dela (reaproveitado no checkout). */
  clienteDaPessoa(
    loja: string,
    usuario: string,
    ambiente: Intencao["ambiente"],
  ): Promise<string | null>;
  /** Reserva atômica do meio (Stripe) antes de criar a sessão; false = Pix pendente. */
  reservarMeio(loja: string, dono: string, ateMs?: number): Promise<boolean>;
  /** Toma a criação desta rodada (uma requisição por vez); false = outra está criando. */
  tomarCriacao(id: string, rodada: number, dono: string): Promise<boolean>;
  /** Solta a trava de criação — só se ainda for deste dono. */
  soltarCriacao(id: string, dono: string): Promise<void>;
  /**
   * Avança a rodada só se ESTE dono ainda segura a trava e nenhuma sessão foi
   * gravada (chave de idempotência presa por sessão nunca entregue).
   */
  avancarSemSessao(id: string, rodada: number, dono: string): Promise<void>;
  /** Desfaz a reserva quando nenhuma sessão foi criada. */
  liberarMeio(loja: string, dono: string): Promise<void>;
};

/** Validade máxima de uma sessão de checkout da Stripe. */
const SESSAO_STRIPE_MS = 24 * 60 * 60 * 1000;
/** A reserva nasce ANTES da sessão (que vale 24 h a partir de quando a Stripe a
 * cria, depois de eventuais retentativas): folga para nunca vencer antes dela. */
const FOLGA_RESERVA_MS = 30 * 60 * 1000;

function repositorioNoBanco(): RepositorioIntencoes {
  const tabela = "brizu_checkout_intencoes";
  const admin = async () => (await import("@/integrations/supabase/client.server")).supabaseAdmin;
  const ler = async (id: string): Promise<LinhaIntencao> => {
    const { data, error } = await (await admin())
      .from(tabela)
      .select("id, rodada, session_id, session_url")
      .eq("id", id)
      .single();
    if (error || !data) throw new Error("CHECKOUT_INTENCAO_INDISPONIVEL");
    return data as unknown as LinhaIntencao;
  };
  return {
    async reservar(i) {
      const db = await admin();
      // uma linha por loja e ambiente (a chave única impede duas)
      const { error: erroUpsert } = await db.from(tabela).upsert(
        {
          shop_id: i.loja,
          user_id: i.usuario,
          price_id: i.preco,
          caminho: i.caminho,
          ambiente: i.ambiente,
        },
        { onConflict: "shop_id,ambiente", ignoreDuplicates: true },
      );
      if (erroUpsert) throw new Error("CHECKOUT_INTENCAO_INDISPONIVEL");
      const { data, error } = await db
        .from(tabela)
        .select("id, rodada, session_id, session_url")
        .eq("shop_id", i.loja)
        .eq("ambiente", i.ambiente)
        .single();
      if (error || !data) throw new Error("CHECKOUT_INTENCAO_INDISPONIVEL");
      return data as unknown as LinhaIntencao;
    },
    async novaRodada(id, rodadaAtual) {
      // condicional: só uma requisição avança a rodada; erro de escrita não é
      // ignorado e a rodada TEM de ter avançado (senão a releitura antiga
      // devolveria a sessão anterior como se fosse nova)
      const { error } = await (
        await admin()
      )
        .from(tabela)
        .update({
          rodada: rodadaAtual + 1,
          session_id: null,
          session_url: null,
          criando_ate: null,
          criando_dono: null,
          atualizada_em: new Date().toISOString(),
        })
        .eq("id", id)
        .eq("rodada", rodadaAtual);
      if (error) throw new Error("CHECKOUT_INTENCAO_INDISPONIVEL");
      const depois = await ler(id);
      if (depois.rodada <= rodadaAtual) throw new Error("CHECKOUT_INTENCAO_INDISPONIVEL");
      return depois;
    },
    async gravarSessao(id, rodada, sessionId, url) {
      const { data, error } = await (
        await admin()
      )
        .from(tabela)
        .update({
          session_id: sessionId,
          session_url: url,
          criando_ate: null,
          criando_dono: null,
          atualizada_em: new Date().toISOString(),
        })
        .eq("id", id)
        .eq("rodada", rodada)
        .select("id");
      const gravou = !error && Array.isArray(data) && data.length === 1;
      if (!gravou) {
        // a sessão existe na Stripe com chave estável: a nova tentativa recebe a
        // MESMA sessão pela idempotência e tenta gravar de novo
        const { logger } = await import("@/lib/infra/logger");
        logger.error("[checkout] sessão criada mas não gravada na intenção", { id, sessionId });
      }
      return gravou;
    },
    async reservarMeio(loja, dono, ateMs) {
      const { reservarMeio } = await import("@/lib/financeiro/billing/subscription-state.server");
      return reservarMeio(
        loja,
        "stripe",
        dono,
        new Date(ateMs ?? Date.now() + SESSAO_STRIPE_MS + FOLGA_RESERVA_MS),
      );
    },
    async tomarCriacao(id, rodada, dono) {
      const { data, error } = await (
        await admin()
      ).rpc("brizu_tomar_criacao_checkout", { _id: id, _rodada: rodada, _dono: dono });
      if (error) throw new Error("CHECKOUT_INTENCAO_INDISPONIVEL");
      return data === true;
    },
    async soltarCriacao(id, dono) {
      const { error } = await (await admin())
        .from(tabela)
        .update({ criando_ate: null, criando_dono: null })
        .eq("id", id)
        .eq("criando_dono", dono);
      // não soltar só atrasa a próxima tentativa até a trava vencer (5 min)
      if (error) {
        const { logger } = await import("@/lib/infra/logger");
        logger.error("[checkout] falha ao soltar a trava de criação", { id });
      }
    },
    async liberarMeio(loja, dono) {
      const { liberarMeio } = await import("@/lib/financeiro/billing/subscription-state.server");
      await liberarMeio(loja, dono);
    },
    async avancarSemSessao(id, rodada, dono) {
      const { error } = await (
        await admin()
      )
        .from(tabela)
        .update({
          rodada: rodada + 1,
          session_id: null,
          session_url: null,
          criando_ate: null,
          criando_dono: null,
          atualizada_em: new Date().toISOString(),
        })
        .eq("id", id)
        .eq("rodada", rodada)
        .eq("criando_dono", dono)
        .is("session_id", null);
      if (error) throw new Error("CHECKOUT_INTENCAO_INDISPONIVEL");
    },
    async clienteDaPessoa(loja, usuario, ambiente) {
      const { clienteDaPessoa } = await import("@/lib/financeiro/billing/cartao-e-faturas.server");
      try {
        return await clienteDaPessoa(loja, usuario, ambiente);
      } catch (e) {
        throw new Error("CHECKOUT_INTENCAO_INDISPONIVEL", { cause: e });
      }
    },
  };
}

/** Assinatura em vigor (bloqueia nova). Incompleta não conta (tratada à parte). */
// fonte única com o checkout da Woovi (subscription-state.server)
import { STATUS_STRIPE_QUE_COBRA as ASSINATURA_EM_VIGOR } from "@/lib/financeiro/billing/subscription-state.server";

/** Janela em que uma assinatura incompleta conta como "aguardando o banco". */

/** Erro na CRIAÇÃO (nada foi criado se a Stripe recusou a credencial). */
function classificarErroDeCriacao(e: unknown): ResultadoCheckout | null {
  const t = (e as { type?: string })?.type;
  const status = (e as { statusCode?: number })?.statusCode;
  // credencial recusada/sem permissão é configuração ERRADA (chave revogada, de
  // outra conta): erro real, nunca "indisponível" — que liberaria outro meio de
  // cobrança (correção 2b; mesma regra de falhaAntesDaSessao)
  if (t === "StripeRateLimitError" || status === 429) return { tipo: "tentar_de_novo" };
  if (t === "StripeIdempotencyError") return { tipo: "tentar_de_novo" };
  if (erroDeTransporte(e)) return { tipo: "ambigua" };
  return null;
}

/**
 * Erro ao LER uma sessão/assinatura que já existe: nunca libera a reserva
 * (a sessão pode estar aberta ou paga) — credencial/transporte = incerto.
 */
function classificarErroDeLeitura(e: unknown): ResultadoCheckout | null {
  const t = (e as { type?: string })?.type;
  const status = (e as { statusCode?: number })?.statusCode;
  if (t === "StripeRateLimitError" || status === 429) return { tipo: "tentar_de_novo" };
  if (t === "StripeAuthenticationError" || t === "StripePermissionError" || erroDeTransporte(e)) {
    return { tipo: "ambigua" };
  }
  return null;
}

async function registrarIndisponivel(r: ResultadoCheckout, i: Intencao) {
  if (r.tipo !== "indisponivel") return r;
  const { logger } = await import("@/lib/infra/logger");
  logger.error("[checkout] credencial da Stripe recusada ao criar a sessão", {
    ambiente: i.ambiente,
    shopId: i.loja,
  });
  return r;
}

/**
 * Depois de criar (ou receber pela idempotência) a sessão: aberta e gravada =
 * ok; já paga com assinatura em vigor = já assinado; paga sem assinatura em
 * vigor = nova rodada; sem link ou sem gravação confirmada = incerta.
 */
/**
 * A assinatura acabou de vez (nada mais será cobrado por ela)? Só então uma
 * compra nova é uma compra nova, e não uma segunda cobrança do mesmo período:
 * - incomplete_expired: o primeiro pagamento nunca aconteceu;
 * - canceled com ended_at: a Stripe encerrou o período (cancelamento no fim do
 *   período fica "active" até lá, e "active" já conta como em vigor).
 * Qualquer outro estado fora de vigor: conferência manual.
 */
function assinaturaTerminou(ass: Stripe.Subscription): boolean {
  if (ass.status === "incomplete_expired") return true;
  return ass.status === "canceled" && typeof ass.ended_at === "number";
}

async function resultadoDaSessao(
  stripe: Stripe,
  s: Stripe.Checkout.Session,
  repo: RepositorioIntencoes,
  linha: { id: string; rodada: number },
): Promise<ResultadoCheckout> {
  if (s.status === "complete") {
    const sub = typeof s.subscription === "string" ? s.subscription : (s.subscription?.id ?? null);
    const gravou = await repo.gravarSessao(linha.id, linha.rodada, s.id, s.url ?? "");
    if (!gravou) return { tipo: "ambigua" };
    // concluída sem assinatura ainda (a Stripe pode demorar a ligar): aguarda
    if (!sub) return { tipo: "aguardando_pagamento" };
    let ass: Stripe.Subscription;
    try {
      ass = await stripe.subscriptions.retrieve(sub);
    } catch (e) {
      return classificarErroDeLeitura(e) ?? { tipo: "ambigua" };
    }
    if (ASSINATURA_EM_VIGOR.includes(ass.status)) return { tipo: "ja_assinado" };
    // incompleta (Pix aguardando o banco): não abre outra — a próxima tentativa
    // lê a sessão gravada e aplica a regra de espera/cancelamento
    if (ass.status === "incomplete") return { tipo: "aguardando_pagamento" };
    // encerrada: só abre outra quando a Stripe confirma o fim (nada mais cobra)
    if (!assinaturaTerminou(ass)) return { tipo: "indisponivel" };
    // paga mas encerrada (cancelada/expirada): nova rodada com chave nova
    try {
      await repo.novaRodada(linha.id, linha.rodada);
    } catch {
      return { tipo: "ambigua" };
    }
    return { tipo: "tentar_de_novo" };
  }
  if (!s.url) return { tipo: "ambigua" };
  const gravou = await repo.gravarSessao(linha.id, linha.rodada, s.id, s.url);
  if (!gravou) return { tipo: "ambigua" };
  return { tipo: "ok", url: s.url, id: s.id };
}

/**
 * Cria (ou reaproveita) a sessão com cartão + Pix Automático para a loja.
 * - Sessão aberta da loja: reaproveita se for do mesmo usuário e preço; senão
 *   expira na Stripe e abre nova rodada (no máximo uma aberta por loja).
 * - Sessão paga: assinatura em vigor = já assinado; incompleta recente =
 *   aguardando o banco; incompleta antiga = cancelada (nada pago) e nova rodada.
 * - Chave de idempotência = intenção + rodada (estável entre tentativas).
 * - Se a Stripe recusar a parte do Pix, refaz só com cartão (alerta no log);
 *   qualquer outra recusa é erro de verdade.
 */
export async function criarSessaoCartaoEPix(
  stripe: Stripe,
  base: Stripe.Checkout.SessionCreateParams,
  /** null = só cartão */
  pix: ReturnType<typeof opcoesCartaoEPix> | null,
  intencao: Intencao,
  repo: RepositorioIntencoes = repositorioNoBanco(),
): Promise<ResultadoCheckout> {
  let linha = await repo.reservar(intencao);
  // o cadastro da própria pessoa; sem um, a Stripe cria (nunca o de quem contratou antes)
  const cliente = await repo.clienteDaPessoa(intencao.loja, intencao.usuario, intencao.ambiente);
  /** Sessão aberta que serve a este pedido: mesmo preço, mesma pessoa e nenhum cadastro alheio. */
  const serve = (s: Stripe.Checkout.Session) => {
    const doCadastro = typeof s.customer === "string" ? s.customer : (s.customer?.id ?? null);
    return (
      s.metadata?.price_id === intencao.preco &&
      s.metadata?.userId === intencao.usuario &&
      (doCadastro === null || doCadastro === cliente)
    );
  };

  // 1) a loja já tem sessão nesta intenção
  if (linha.session_id) {
    const anterior = linha.session_id;
    try {
      const atual = await stripe.checkout.sessions.retrieve(anterior);
      if (atual.status === "open") {
        if (serve(atual)) {
          if (!atual.url) return { tipo: "ambigua" };
          // a reserva do meio passa a cobrir até a sessão vencer (com folga)
          const vence = atual.expires_at
            ? atual.expires_at * 1000 + 10 * 60 * 1000
            : Date.now() + SESSAO_STRIPE_MS;
          if (!(await repo.reservarMeio(intencao.loja, crypto.randomUUID(), vence))) {
            return { tipo: "aguardando_pagamento" };
          }
          return { tipo: "ok", url: atual.url, id: atual.id };
        }
        // outro plano, pessoa ou cadastro: expira a aberta (só uma por loja) e segue
        try {
          await stripe.checkout.sessions.expire(atual.id);
        } catch (e) {
          // não expirou (ex.: outra aba acabou de PAGAR): não abre outra no
          // escuro — a próxima tentativa relê a sessão e decide
          if ((e as { type?: string })?.type === "StripeInvalidRequestError") {
            return { tipo: "tentar_de_novo" };
          }
          throw e;
        }
      } else if (atual.status === "complete") {
        const sub =
          typeof atual.subscription === "string"
            ? atual.subscription
            : (atual.subscription?.id ?? null);
        // concluída sem assinatura ligada: aguarda e NUNCA abre outra só pela
        // idade — pode haver pagamento ainda não reconciliado. Passada a
        // validade da sessão, é anomalia: conferência manual (não cobra de novo)
        if (!sub) {
          if (Date.now() - atual.created * 1000 < SESSAO_STRIPE_MS) {
            return { tipo: "aguardando_pagamento" };
          }
          const { logger } = await import("@/lib/infra/logger");
          logger.error("[checkout] sessão Stripe concluída sem assinatura — conferir", {
            ambiente: intencao.ambiente,
            shopId: intencao.loja,
            sessionId: atual.id,
          });
          return { tipo: "indisponivel" };
        }
        if (sub) {
          const ass = await stripe.subscriptions.retrieve(sub);
          // paga por quem deixou de ser a dona: não impede a de agora, desde que já não vá renovar
          const deQuemSaiu = !!atual.metadata?.userId && atual.metadata.userId !== intencao.usuario;
          const acabaSozinha =
            deQuemSaiu &&
            ass.cancel_at_period_end &&
            (ass.status === "active" || ass.status === "trialing");
          if (ASSINATURA_EM_VIGOR.includes(ass.status) && !acabaSozinha) {
            // o encerramento da cobrança de quem saiu ainda está em andamento
            return { tipo: deQuemSaiu ? "tentar_de_novo" : "ja_assinado" };
          }
          if (ass.status === "incomplete") {
            // Pix aguardando autorização no banco: o cliente pode autorizar a
            // qualquer momento — nunca cancela nem abre outra. A Stripe expira
            // a incompleta sozinha (incomplete_expired, ~23 h) e aí libera.
            return { tipo: "aguardando_pagamento" };
          }
          // encerrada: só abre outra quando a Stripe confirma o fim
          if (!acabaSozinha && !assinaturaTerminou(ass)) {
            const { logger } = await import("@/lib/infra/logger");
            logger.error("[checkout] assinatura sem término confirmado — conferir", {
              ambiente: intencao.ambiente,
              shopId: intencao.loja,
            });
            return { tipo: "indisponivel" };
          }
        }
      }
    } catch (e) {
      // sessão/assinatura gravada que a credencial atual não enxerga (troca de
      // conta/chave Stripe): ela pode estar aberta ou paga na conta anterior —
      // não abre outra no escuro; precisa de conferência manual
      if ((e as { code?: string })?.code === "resource_missing") {
        const { logger } = await import("@/lib/infra/logger");
        logger.error("[checkout] sessão gravada não existe nesta conta Stripe — conferir", {
          ambiente: intencao.ambiente,
          shopId: intencao.loja,
          sessionId: linha.session_id,
        });
        return { tipo: "indisponivel" };
      }
      const c = classificarErroDeLeitura(e);
      if (c) return c;
      throw e;
    }
    // encerrada (expirada, paga sem vigor ou trocada): nova rodada
    linha = await repo.novaRodada(linha.id, linha.rodada);
    if (linha.session_id && linha.session_id !== anterior && linha.session_url) {
      // outra requisição já criou a sessão da nova rodada: só serve se for do
      // MESMO plano e usuário
      try {
        const outra = await stripe.checkout.sessions.retrieve(linha.session_id);
        if (outra.status === "open" && outra.url && serve(outra)) {
          return { tipo: "ok", url: outra.url, id: outra.id };
        }
      } catch (e) {
        const c = classificarErroDeLeitura(e);
        if (c) return c;
        if ((e as { code?: string })?.code !== "resource_missing") throw e;
      }
      return { tipo: "tentar_de_novo" };
    }
  }

  // 2) cria
  const chave = `brizu-checkout:${linha.id}:${linha.rodada}`;
  // só o preço vai na metadata (o caminho fica no banco): tela e API mandam os
  // MESMOS dados, exigência da chave de idempotência compartilhada
  const metadata = { ...(base.metadata ?? {}), price_id: intencao.preco };
  const comCliente = cliente ? { customer: cliente } : {};
  const comPix =
    pix &&
    ({
      ...base,
      ...comCliente,
      ...pix,
      metadata,
    } as unknown as Stripe.Checkout.SessionCreateParams);
  // um meio por loja: reserva ANTES de criar (barreira atômica no banco contra
  // um Pix Woovi pagável). Dono = esta requisição; liberar nunca apaga a
  // reserva de uma sessão já gravada por outra requisição (regra no banco).
  // uma requisição por loja cria por vez: as outras tentam de novo em instantes
  const donoTrava = crypto.randomUUID();
  if (!(await repo.tomarCriacao(linha.id, linha.rodada, donoTrava))) {
    return { tipo: "tentar_de_novo" };
  }
  try {
    return await criarComTrava(
      stripe,
      base,
      comPix,
      comCliente,
      metadata,
      chave,
      intencao,
      repo,
      linha,
      donoTrava,
    );
  } finally {
    await repo.soltarCriacao(linha.id, donoTrava);
  }
}

async function criarComTrava(
  stripe: Stripe,
  base: Stripe.Checkout.SessionCreateParams,
  comPix: Stripe.Checkout.SessionCreateParams | null,
  comCliente: { customer?: string },
  metadata: Record<string, string>,
  chave: string,
  intencao: Intencao,
  repo: RepositorioIntencoes,
  linha: LinhaIntencao,
  donoTrava: string,
): Promise<ResultadoCheckout> {
  const dono = crypto.randomUUID();
  if (!(await repo.reservarMeio(intencao.loja, dono))) {
    return { tipo: "aguardando_pagamento" };
  }
  try {
    if (comPix) {
      const s = await stripe.checkout.sessions.create(comPix, {
        apiVersion: STRIPE_API_VERSION_PIX,
        idempotencyKey: `${chave}:pix`,
      });
      return resultadoDaSessao(stripe, s, repo, linha);
    }
  } catch (e) {
    const tipo = (e as { type?: string })?.type;
    const recusouPix = tipo === "StripeInvalidRequestError" && recusaDoPix(e);
    if (!recusouPix && naoCriouSessao(e)) await repo.liberarMeio(intencao.loja, dono);
    await destravarChave(e, repo, linha, donoTrava);
    const c = classificarErroDeCriacao(e);
    if (c) return registrarIndisponivel(c, intencao);
    if (!recusouPix) throw e;
    // a Stripe recusou a parte do Pix: alerta — a venda segue no cartão
    const { logger } = await import("@/lib/infra/logger");
    logger.error("[checkout] Stripe recusou o Pix Automático; seguindo só com cartão", {
      code: (e as { code?: string }).code,
      param: (e as { param?: string }).param,
    });
  }
  try {
    const s = await stripe.checkout.sessions.create(
      { ...base, ...comCliente, payment_method_types: ["card"], metadata },
      { idempotencyKey: `${chave}:cartao` },
    );
    return resultadoDaSessao(stripe, s, repo, linha);
  } catch (e) {
    // nenhuma sessão criada com certeza (credencial/parâmetro): libera o meio
    if (naoCriouSessao(e)) await repo.liberarMeio(intencao.loja, dono);
    await destravarChave(e, repo, linha, donoTrava);
    const c = classificarErroDeCriacao(e);
    if (c) return registrarIndisponivel(c, intencao);
    throw e;
  }
}

/** Erro em que a Stripe certamente NÃO criou a sessão (nada a pagar). */
function naoCriouSessao(e: unknown): boolean {
  const t = (e as { type?: string })?.type;
  const status = (e as { statusCode?: number })?.statusCode;
  return (
    t === "StripeAuthenticationError" ||
    t === "StripePermissionError" ||
    t === "StripeInvalidRequestError" ||
    // limite de requisições: a Stripe recusou o pedido antes de processar
    t === "StripeRateLimitError" ||
    status === 429
  );
}

/**
 * Chave de idempotência presa: a mesma chave foi usada com outros parâmetros.
 * Só acontece SEGURANDO a trava de criação e sem sessão gravada (condição da
 * trava): ou seja, a sessão daquela chave veio de uma tentativa anterior que
 * criou e não gravou — e sem gravação o link nunca foi entregue. Avança a
 * rodada para a próxima tentativa usar chave nova.
 */
async function destravarChave(
  e: unknown,
  repo: RepositorioIntencoes,
  linha: { id: string; rodada: number },
  donoTrava: string,
): Promise<void> {
  if ((e as { type?: string })?.type !== "StripeIdempotencyError") return;
  try {
    // só avança se esta requisição ainda segura a trava e nada foi gravado
    await repo.avancarSemSessao(linha.id, linha.rodada, donoTrava);
  } catch {
    // outra requisição já avançou: a próxima tentativa lê a rodada nova
  }
}
