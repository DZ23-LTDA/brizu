/**
 * Pagamento do plano que voltou para quem pagou: fica registrado para a plataforma (painel de cobrança) e a responsável
 * pelo estabelecimento é avisada uma vez. O registro mora em payment_provider_events:
 *  - received: acesso restrito, contestação ainda aberta;
 *  - failed: o dinheiro voltou de vez e a Stripe ainda não confirmou o cancelamento (a conferência diária tenta de novo);
 *  - processed: assinatura cancelada, confirmada pela Stripe, ou Pix estornado;
 *  - skipped: a contestação foi ganha e o plano voltou.
 * A contestação perdida de um período anterior, o Pix que a Woovi devolve com outro código ou valor e a contestação que o
 * banco reverteu depois do cancelamento também ficam aqui, e quem é avisada é a plataforma. O mesmo vale para a
 * assinatura nova com o documento ou o cartão de uma contestação perdida, e para a devolução feita pela tela da plataforma
 * que a Stripe recusou depois de aceitar. O Pix devolvido em parte na Woovi só fica registrado: não muda o plano nem avisa.
 */
import { linkParaATelaDaLoja } from "@/lib/loja/link-para-a-tela";
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { origemDoSite } from "@/lib/config/publico";
import type {
  MotivoDoDesfazimento,
  PagamentoDesfeito,
  PerdaAnterior,
} from "@/lib/financeiro/billing/pagamento-desfeito.server";
import { sendEmail } from "@/lib/email/send.server";
import { renderTemplate } from "@/lib/email/templates";
import { formatBRLCents } from "@/data/stripe-catalog";
import { DEFAULT_TZ } from "@/lib/comum/datetime";
import { logger } from "@/lib/infra/logger";
import { textoDoRamo, type TextoDoRamo } from "@/lib/loja/ramos";

export const REGISTRO_DO_DESFEITO = "plano_desfeito";
export type MotivoDoRegistro = MotivoDoDesfazimento | "pix_estornado";
export const PERDA_ANTERIOR = "perda_de_periodo_anterior";
const PIX_DIVERGENTE = "pix_divergente";
const CONTESTACAO_REVERTIDA = "contestacao_revertida";
const CONTESTACAO_ANTERIOR = "contestacao_anterior";
const DEVOLUCAO_FALHOU = "devolucao_falhou";
export const PIX_EM_PARTE = "pix_devolvido_em_parte";
type Detalhe = {
  motivo:
    | MotivoDoRegistro
    | typeof PERDA_ANTERIOR
    | typeof PIX_DIVERGENTE
    | typeof CONTESTACAO_REVERTIDA
    | typeof CONTESTACAO_ANTERIOR
    | typeof DEVOLUCAO_FALHOU
    | typeof PIX_EM_PARTE;
  acessoCaiu: boolean;
  aviso?: string;
  /** só na perda de período anterior; valor em centavos */
  perda?: Pick<PerdaAnterior, "valor" | "inicio" | "fim">;
  /** só no Pix que não confere; em centavos */
  divergencia?: { esperado: number; recebido: number | null };
  /** só na contestação revertida: a assinatura já tinha sido cancelada */
  revertida?: true;
  /** só na assinatura nova: o que ela tem em comum com uma contestação perdida */
  emComum?: "documento" | "cartao";
  /** só na devolução que falhou depois de aceita; valor em centavos */
  devolucao?: { valor: number; planoEncerrado: boolean };
  /** só no Pix devolvido em parte na Woovi; em centavos */
  parcial?: { devolvido: number; pago: number };
};

const SEM_CAIXA = "@dz23.local";
/** Aviso começado há mais que isto e não terminado: o processo caiu no meio, e a conferência diária retoma. */
const AVISO_PARADO_MS = 15 * 60_000;
const AVISO_ATE_DIAS = 7;

const chave = (assinatura: string, referencia: string) => `${assinatura}:${referencia}`;

export const oQueContinua = (doRamo: TextoDoRamo) =>
  doRamo(
    "Seus dados continuam guardados. Você ainda pode ver tudo, atender os horários já marcados, devolver valores aos clientes e exportar.",
  );

export function textoDoAviso(motivo: MotivoDoRegistro, loja: string | null, doRamo: TextoDoRamo) {
  const continua = oQueContinua(doRamo);
  const de = loja ? ` de ${loja}` : "";
  switch (motivo) {
    case "contestacao_aberta":
      return {
        assunto: "Sua assinatura do Brizu está pausada",
        mensagem: `O banco emissor do cartão abriu uma contestação do pagamento da assinatura do Brizu${de}. Enquanto ela é analisada, o plano fica pausado. ${continua} Se a contestação for encerrada a favor do pagamento, o plano volta sozinho. Se ela foi feita por engano, fale com o banco emissor e com a equipe do Brizu.`,
      };
    case "contestacao_perdida":
      return {
        assunto: "Sua assinatura do Brizu foi encerrada",
        mensagem: `A contestação do pagamento da assinatura do Brizu${de} terminou, e o valor voltou para o cartão. Por isso a assinatura foi encerrada e não haverá novas cobranças. ${continua} Para voltar a usar tudo, escolha um plano quando quiser.`,
      };
    default:
      return {
        assunto: "Sua assinatura do Brizu foi encerrada",
        mensagem: `O pagamento da assinatura do Brizu${de} foi devolvido. Por isso o período pago foi encerrado. ${continua} Para voltar a usar tudo, escolha um plano quando quiser.`,
      };
  }
}

async function avisarResponsavel(shopId: string, motivo: MotivoDoRegistro): Promise<boolean> {
  const { data: loja, error } = await supabaseAdmin
    .from("shops")
    .select("name, owner_id, ramos")
    .eq("id", shopId)
    .maybeSingle();
  if (error) return false;
  if (!loja?.owner_id) return true;
  return avisarPessoa(
    { userId: loja.owner_id, shopId },
    textoDoAviso(motivo, loja.name, textoDoRamo(loja.ramos)),
    "pagamento_desfeito",
  );
}

/**
 * E-mail e push de cobrança para uma pessoa. Verdadeiro se um dos dois chegou ao provedor. Sem estabelecimento (já
 * excluído), o push abre o início do aplicativo.
 */
export async function avisarPessoa(
  { userId, shopId }: { userId: string; shopId: string | null },
  { assunto, mensagem }: { assunto: string; mensagem: string },
  tipo: string,
): Promise<boolean> {
  let entregou = false;
  const { data } = await supabaseAdmin.auth.admin.getUserById(userId);
  const email = data?.user?.email;
  if (email && !email.endsWith(SEM_CAIXA)) {
    const { html, text } = renderTemplate("billing-notice", {
      message: mensagem,
      link: `${origemDoSite()}/planos`,
    });
    const envio = await sendEmail({
      to: email,
      subject: assunto,
      html,
      text,
      tags: [{ name: "tipo", value: tipo }],
    });
    entregou = envio.ok;
  }
  // no aplicativo não se oferece plano: o push só leva à tela da assinatura
  const { sendPushToUser } = await import("@/lib/infra/push.server");
  try {
    const push = await sendPushToUser(userId, {
      title: assunto,
      body: "Veja o que mudou e o que continua funcionando.",
      url: shopId ? linkParaATelaDaLoja(shopId, "assinaturas") : "/app",
    });
    return entregou || push.sent > 0;
  } catch {
    // o e-mail que já saiu não pode sair de novo por causa do push
    return entregou;
  }
}

/** "R$ 99,00, período de 01/02/2026 a 01/03/2026" */
export function textoDaPerda(p: Pick<PerdaAnterior, "valor" | "inicio" | "fim">): string {
  const dia = (s: number) =>
    new Date(s * 1000).toLocaleDateString("pt-BR", { timeZone: DEFAULT_TZ });
  return `${formatBRLCents(p.valor)}, período de ${dia(p.inicio)} a ${dia(p.fim)}`;
}

/** O que a Woovi respondeu, em uma linha, para o painel e o e-mail da plataforma. */
export function textoDaDivergencia(d: NonNullable<Detalhe["divergencia"]>): string {
  if (d.recebido === d.esperado) return "o código da cobrança não é o nosso";
  const recebido = d.recebido === null ? "sem valor" : formatBRLCents(d.recebido);
  return `esperado ${formatBRLCents(d.esperado)}, recebido ${recebido}`;
}

/** O que a assinatura nova tem em comum com a contestação perdida, para o painel e o e-mail da plataforma. */
export function textoDoEmComum(emComum: NonNullable<Detalhe["emComum"]>): string {
  return emComum === "documento" ? "mesmo CNPJ ou CPF" : "mesmo cartão";
}

export function textoDoParcial(p: NonNullable<Detalhe["parcial"]>): string {
  return `${formatBRLCents(p.devolvido)} de ${formatBRLCents(p.pago)}; o plano não muda`;
}

function textoParaPlataforma(
  { perda, divergencia, revertida, emComum, devolucao }: Detalhe,
  loja: string,
) {
  if (devolucao)
    return {
      assunto: "Uma devolução de mensalidade falhou",
      mensagem: `A Stripe tinha aceitado devolver ${formatBRLCents(devolucao.valor)} a ${loja}, mas a devolução falhou, e o dinheiro não chegou a quem pagou. ${devolucao.planoEncerrado ? "O plano já foi encerrado por causa dela. " : ""}Veja o motivo em Plataforma > Cobrança, na aba Devolver mensalidade, combine outro meio com a pessoa responsável ou tente de novo.`,
    };
  if (emComum)
    return {
      assunto: "Assinatura nova ligada a uma contestação perdida",
      mensagem: `A assinatura nova de ${loja} tem o ${textoDoEmComum(emComum)} de outra, cujo pagamento foi contestado e perdido. Nada foi bloqueado. Confira o estabelecimento em Plataforma > Cobrança antes de decidir: pode ser a mesma pessoa voltando a pagar.`,
    };
  if (revertida)
    return {
      assunto: "Contestação revertida depois do cancelamento",
      mensagem: `O banco reverteu, a favor do pagamento, uma contestação do plano de ${loja}, mas a assinatura já tinha sido cancelada, e não dá para reabrir. Para devolver o que foi pago, conceda o plano em Plataforma > Cobrança até o fim do período. Para voltar a renovar, a responsável assina de novo. Se ela já assinou, confira se o período foi cobrado duas vezes.`,
    };
  if (divergencia)
    return {
      assunto: "Pix de plano que não confere",
      mensagem: `A Woovi respondeu sobre um Pix do plano de ${loja} com dados diferentes dos nossos: ${textoDaDivergencia(divergencia)}. Nada mudou no plano. Confira a cobrança no painel da Woovi. Quando este Pix perder a validade, o estabelecimento pode pagar por outro meio.`,
    };
  return {
    assunto: "Contestação perdida de um período anterior",
    mensagem: `A contestação de um pagamento antigo do plano de ${loja} foi perdida: ${textoDaPerda(perda!)}. Ela não é do período atual, então a assinatura não foi cancelada.`,
  };
}

async function avisarPlataforma(shopId: string, detalhe: Detalhe): Promise<boolean> {
  const { data: equipe, error } = await supabaseAdmin
    .from("user_roles")
    .select("user_id")
    .eq("role", "super_admin");
  if (error) return false;
  const { data: loja } = await supabaseAdmin
    .from("shops")
    .select("name")
    .eq("id", shopId)
    .maybeSingle();
  const { assunto, mensagem } = textoParaPlataforma(detalhe, loja?.name ?? "um estabelecimento");
  const { html, text } = renderTemplate("billing-notice", {
    message: mensagem,
    link: `${origemDoSite()}/platform/billing`,
  });
  let entregou = false;
  for (const { user_id } of equipe) {
    const { data } = await supabaseAdmin.auth.admin.getUserById(user_id);
    const email = data?.user?.email;
    if (!email || email.endsWith(SEM_CAIXA)) continue;
    const envio = await sendEmail({
      to: email,
      subject: assunto,
      html,
      text,
      tags: [{ name: "tipo", value: detalhe.motivo }],
    });
    entregou ||= envio.ok;
  }
  return entregou;
}

type Registro = { id: string; shop_id: string | null; raw_payload: unknown };

/** Um envio por registro, mesmo com duas rodadas juntas: quem marca primeiro envia; se falhar, a marca sai. */
async function avisarUmaVez(r: Registro): Promise<void> {
  const detalhe = r.raw_payload as Detalhe;
  const paraPlataforma = !!(
    detalhe.perda ||
    detalhe.divergencia ||
    detalhe.revertida ||
    detalhe.emComum ||
    detalhe.devolucao
  );
  if (!r.shop_id || !(detalhe.acessoCaiu || paraPlataforma)) return;
  const parado =
    !!detalhe.aviso &&
    detalhe.aviso !== "enviado" &&
    Date.now() - Date.parse(detalhe.aviso) > AVISO_PARADO_MS;
  if (detalhe.aviso && !parado) return;
  const gravar = (aviso: string | undefined, antes: string | undefined) => {
    const q = supabaseAdmin
      .from("payment_provider_events")
      .update({ raw_payload: { ...detalhe, aviso } })
      .eq("id", r.id);
    return (antes ? q.eq("raw_payload->>aviso", antes) : q.is("raw_payload->>aviso", null)).select(
      "id",
    );
  };
  const reserva = new Date().toISOString();
  const { data, error } = await gravar(reserva, detalhe.aviso);
  if (error || !data?.length) return;
  let saiu = false;
  try {
    saiu = paraPlataforma
      ? await avisarPlataforma(r.shop_id, detalhe)
      : await avisarResponsavel(r.shop_id, detalhe.motivo as MotivoDoRegistro);
  } catch {
    saiu = false;
  }
  if (!saiu) {
    logger.warn("[plano-desfeito] aviso não saiu", { loja: r.shop_id, motivo: detalhe.motivo });
  }
  await gravar(saiu ? "enviado" : undefined, reserva);
}

/** Grava (ou completa) o registro e avisa a responsável se o acesso caiu. Repetir não duplica nada. */
export async function registrarPagamentoDesfeito(de: {
  shopId: string;
  assinatura: string;
  desfeito: PagamentoDesfeito | { motivo: "pix_estornado"; referencia: string };
  acessoCaiu: boolean;
}): Promise<void> {
  await registrar(
    de.shopId,
    chave(de.assinatura, de.desfeito.referencia),
    { motivo: de.desfeito.motivo, acessoCaiu: de.acessoCaiu },
    de.desfeito.motivo === "pix_estornado" ? "processed" : "received",
  );
}

/** Perdeu-se a contestação de um período que já passou: nada muda no plano, e a plataforma fica sabendo uma vez. */
export async function registrarPerdaAnterior(
  shopId: string,
  assinatura: string,
  { referencia, ...perda }: PerdaAnterior,
): Promise<void> {
  await registrar(
    shopId,
    chave(assinatura, referencia),
    { motivo: PERDA_ANTERIOR, acessoCaiu: false, perda },
    "processed",
  );
}

/** A Woovi respondeu com outro código ou valor: nada muda no plano, e a plataforma fica sabendo uma vez. */
export async function registrarCobrancaDivergente(
  shopId: string,
  pix: string,
  divergencia: NonNullable<Detalhe["divergencia"]>,
): Promise<void> {
  await registrar(
    shopId,
    chave("pix-divergente", pix),
    { motivo: PIX_DIVERGENTE, acessoCaiu: false, divergencia },
    "processed",
  );
}

/** A Stripe aceitou a devolução pedida pela plataforma e depois ela falhou: a plataforma fica sabendo uma vez. */
export async function registrarDevolucaoQueFalhou(
  shopId: string,
  id: string,
  devolucao: NonNullable<Detalhe["devolucao"]>,
): Promise<void> {
  await registrar(
    shopId,
    chave("devolucao-falhou", id),
    { motivo: DEVOLUCAO_FALHOU, acessoCaiu: false, devolucao },
    "processed",
  );
}

/** Pix do plano devolvido em parte pelo painel da Woovi: um registro por Pix, com o total devolvido até agora. */
export async function registrarPixEmParte(
  shopId: string,
  pix: string,
  parcial: NonNullable<Detalhe["parcial"]>,
): Promise<void> {
  const eventId = chave("pix-em-parte", pix);
  const detalhe: Detalhe = { motivo: PIX_EM_PARTE, acessoCaiu: false, parcial };
  await registrar(shopId, eventId, detalhe, "processed");
  // outra parte devolvida depois: o mesmo registro passa a dizer o total novo
  const { error } = await supabaseAdmin
    .from("payment_provider_events")
    .update({ raw_payload: detalhe })
    .eq("provider", REGISTRO_DO_DESFEITO)
    .eq("event_id", eventId);
  if (error) throw new Error("plano_desfeito_sem_registro");
}

/**
 * Contestações que a Stripe diz ganhas agora, mas que constam aqui como perdidas, com a assinatura já cancelada: o banco
 * reverteu a decisão. O cancelamento não tem volta na Stripe, então a plataforma fica sabendo uma vez, com o caminho para
 * restaurar.
 */
export async function alertarContestacoesRevertidas(ganhas: ReadonlySet<string>): Promise<void> {
  if (ganhas.size === 0) return;
  for (let pagina = 0; ; pagina++) {
    const { data, error } = await supabaseAdmin
      .from("payment_provider_events")
      .select("event_id, shop_id")
      .eq("provider", REGISTRO_DO_DESFEITO)
      .eq("event_type", "contestacao_perdida")
      .eq("processing_status", "processed")
      .order("id")
      .range(pagina * 500, pagina * 500 + 499);
    if (error) throw new Error("plano_desfeito_indisponivel");
    for (const e of data) {
      const contestacao = e.event_id.split(":")[1]!;
      if (!e.shop_id || !ganhas.has(contestacao)) continue;
      await registrar(
        e.shop_id,
        chave("contestacao-revertida", contestacao),
        { motivo: CONTESTACAO_REVERTIDA, acessoCaiu: false, revertida: true },
        "processed",
      );
    }
    if (data.length < 500) return;
  }
}

export type ContestacaoPerdida = {
  contestacao: string;
  assinatura: string;
  cartao: string | null;
  aberta_em: string;
};
export type AssinaturaNova = {
  assinatura: string;
  cartao: string | null;
  criada_em: string;
};

/**
 * O banco guarda só o resumo do documento e do cartão das contestações perdidas, e daqui sai o aviso à plataforma, um por
 * assinatura nascida depois com um dos dois. Ninguém é bloqueado.
 */
export async function alertarContestacoesAnteriores(de: {
  perdidas: ContestacaoPerdida[];
  revertidas: ReadonlySet<string>;
  assinaturas: AssinaturaNova[];
}): Promise<void> {
  const { data, error } = await supabaseAdmin.rpc("brizu_conferir_contestacoes_perdidas", {
    _perdidas: de.perdidas,
    _revertidas: [...de.revertidas],
    _assinaturas: de.assinaturas,
  });
  if (error) throw new Error("contestacoes_perdidas_indisponiveis");
  for (const { assinatura, estabelecimento, dado } of data) {
    await registrar(
      estabelecimento,
      chave("contestacao-anterior", assinatura),
      {
        motivo: CONTESTACAO_ANTERIOR,
        acessoCaiu: false,
        emComum: dado === "documento" ? "documento" : "cartao",
      },
      "processed",
    );
  }
}

async function registrar(
  shopId: string,
  eventId: string,
  detalhe: Detalhe,
  situacao: "received" | "processed",
): Promise<void> {
  const { error } = await supabaseAdmin.from("payment_provider_events").insert({
    provider: REGISTRO_DO_DESFEITO,
    event_id: eventId,
    event_type: detalhe.motivo,
    shop_id: shopId,
    raw_payload: detalhe,
    processing_status: situacao,
  });
  if (error && error.code !== "23505") throw new Error("plano_desfeito_sem_registro");
  const { data: gravado, error: erroLeitura } = await supabaseAdmin
    .from("payment_provider_events")
    .select("id, shop_id, raw_payload")
    .eq("provider", REGISTRO_DO_DESFEITO)
    .eq("event_id", eventId)
    .maybeSingle();
  if (erroLeitura || !gravado) throw new Error("plano_desfeito_sem_registro");
  const antes = gravado.raw_payload as Detalhe;
  // a contestação aberta que foi perdida muda de motivo, e a responsável recebe o segundo aviso
  if (antes.motivo !== detalhe.motivo || (detalhe.acessoCaiu && !antes.acessoCaiu)) {
    const novo: Detalhe = {
      ...detalhe,
      acessoCaiu: !detalhe.perda && (antes.acessoCaiu || detalhe.acessoCaiu),
    };
    const { error: erroTroca } = await supabaseAdmin
      .from("payment_provider_events")
      .update({ event_type: novo.motivo, raw_payload: novo, processing_status: situacao })
      .eq("id", gravado.id);
    if (erroTroca) throw new Error("plano_desfeito_sem_registro");
    gravado.raw_payload = novo;
  }
  await avisarUmaVez(gravado);
}

/** `erro` nulo: a Stripe confirmou que a assinatura acabou. */
export async function marcarCancelamento(
  assinatura: string,
  desfeito: PagamentoDesfeito,
  erro: string | null,
): Promise<void> {
  const { error } = await supabaseAdmin
    .from("payment_provider_events")
    .update({
      processing_status: erro ? "failed" : "processed",
      processing_error: erro,
      processed_at: erro ? null : new Date().toISOString(),
    })
    .eq("provider", REGISTRO_DO_DESFEITO)
    .eq("event_id", chave(assinatura, desfeito.referencia));
  if (error) logger.error("[plano-desfeito] situação do cancelamento não gravada", { assinatura });
}

/** A Stripe diz que a assinatura já acabou: nada mais fica pendente, mesmo que a resposta do cancelamento tenha se perdido. */
export async function confirmarCancelada(assinatura: string): Promise<void> {
  const { error } = await supabaseAdmin
    .from("payment_provider_events")
    .update({
      processing_status: "processed",
      processing_error: null,
      processed_at: new Date().toISOString(),
    })
    .eq("provider", REGISTRO_DO_DESFEITO)
    .like("event_id", `${assinatura}:%`)
    .in("processing_status", ["received", "failed"]);
  if (error) throw new Error("plano_desfeito_sem_registro");
}

export async function temPagamentoDesfeito(assinatura: string): Promise<boolean> {
  const { data, error } = await supabaseAdmin
    .from("payment_provider_events")
    .select("id")
    .eq("provider", REGISTRO_DO_DESFEITO)
    .like("event_id", `${assinatura}:%`)
    .neq("event_type", PERDA_ANTERIOR)
    .neq("processing_status", "skipped")
    .limit(1);
  if (error) throw new Error("plano_desfeito_indisponivel");
  return data.length > 0;
}

/** A assinatura voltou a valer (contestação ganha): o caso sai do painel da plataforma. */
export async function encerrarRegistros(assinatura: string): Promise<void> {
  const { error } = await supabaseAdmin
    .from("payment_provider_events")
    .update({ processing_status: "skipped", processed_at: new Date().toISOString() })
    .eq("provider", REGISTRO_DO_DESFEITO)
    .like("event_id", `${assinatura}:%`)
    .in("processing_status", ["received", "failed"]);
  if (error) logger.error("[plano-desfeito] caso resolvido não baixado", { assinatura });
}

/** Avisos que não saíram na hora (provedor fora, processo interrompido). */
export async function retomarAvisos(): Promise<void> {
  const desde = new Date(Date.now() - AVISO_ATE_DIAS * 86_400_000).toISOString();
  for (let pagina = 0; ; pagina++) {
    const { data, error } = await supabaseAdmin
      .from("payment_provider_events")
      .select("id, shop_id, raw_payload")
      .eq("provider", REGISTRO_DO_DESFEITO)
      .neq("processing_status", "skipped")
      .gte("received_at", desde)
      .order("id")
      .range(pagina * 200, pagina * 200 + 199);
    if (error) throw new Error("plano_desfeito_indisponivel");
    for (const r of data) await avisarUmaVez(r);
    if (data.length < 200) return;
  }
}
