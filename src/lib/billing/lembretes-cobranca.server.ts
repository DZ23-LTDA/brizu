/**
 * Lembretes de cobrança ao dono da loja (decisão do dono, 2026-11-25):
 * 2 dias antes do vencimento e no 1º, 2º e 3º dia de atraso (a carência).
 * Passou a carência, a loja vira Vitrine (sem agenda).
 *
 * Rodam na rotina de cobrança (/api/public/hooks/billing-reconcile), às 09:00
 * e de novo às 10:00 de Brasília. Cada lembrete sai uma vez: o registro em
 * brizu_lembretes_cobranca (loja, tipo, vencimento) é reservado ANTES do envio
 * e marcado como entregue depois. Nenhum canal entregou: a reserva é solta na
 * hora. Reserva não entregue há mais de 15 minutos (processo caiu no meio) é
 * retomada pela execução das 10:00 — no pior caso sai repetido.
 */
import { DEFAULT_TZ } from "@/lib/datetime";
import { logger } from "@/lib/logger";

export type TipoLembrete =
  | "vence_em_2_dias"
  | "atrasado_dia_1"
  | "atrasado_dia_2"
  | "atrasado_dia_3";

const DIA_MS = 24 * 3600 * 1000;
const FUSO = DEFAULT_TZ;
/** Meia-noite (UTC) do dia do calendário de Brasília de uma data. */
const FORMATO_DIA = new Intl.DateTimeFormat("en-US", {
  timeZone: FUSO,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});
const diaCivil = (d: Date) => {
  const p = Object.fromEntries(FORMATO_DIA.formatToParts(d).map((x) => [x.type, x.value]));
  return Date.UTC(Number(p.year), Number(p.month) - 1, Number(p.day));
};
/** Dias de calendário (Brasília) de `de` até `ate`. */
const diasCivis = (de: Date, ate: Date) => Math.round((diaCivil(ate) - diaCivil(de)) / DIA_MS);
import { CARENCIA_DIAS } from "@/lib/billing/trial";
export { CARENCIA_DIAS };
/** Antecedência do lembrete antes do vencimento (dias). */
export const AVISO_ANTES_DIAS = 2;
/** Reserva não entregue há mais que isso é retomada. */
export const RESERVA_EXPIRA_MS = 15 * 60 * 1000;

/** Qual lembrete cabe agora para um vencimento (ou nenhum). */
export function lembreteDevido(vencimento: Date, agora: Date): TipoLembrete | null {
  const falta = vencimento.getTime() - agora.getTime();
  // antes do vencimento: pelo dia do calendário (rotina diária às 09:00 — um
  // vencimento às 09:05 daqui a 2 dias ainda recebe o aviso hoje)
  if (falta > 0) return diasCivis(agora, vencimento) <= AVISO_ANTES_DIAS ? "vence_em_2_dias" : null;
  const dia = Math.floor(-falta / DIA_MS) + 1;
  if (dia >= 1 && dia <= CARENCIA_DIAS) return `atrasado_dia_${dia}` as TipoLembrete;
  return null;
}

/** Texto do lembrete (assunto e mensagem), em português, sem dados sensíveis. */
export function textoDoLembrete(
  tipo: TipoLembrete,
  vencimento: Date,
  nomeDaLoja: string | null,
  agora?: Date,
): { assunto: string; mensagem: string } {
  const data = vencimento.toLocaleDateString("pt-BR", { timeZone: FUSO });
  const loja = nomeDaLoja ? ` de ${nomeDaLoja}` : "";
  if (tipo === "vence_em_2_dias") {
    // diferença em dias do calendário de Brasília (não em horas): 25 h depois,
    // mas no dia seguinte, é "amanhã"
    const dias = agora ? diasCivis(agora, vencimento) : 2;
    const quando = dias <= 0 ? "hoje" : dias === 1 ? "amanhã" : `em ${dias} dias`;
    return {
      assunto: `Sua assinatura do Brizu vence ${quando}`,
      mensagem: `A assinatura do Brizu${loja} vence ${quando} (${data}). Garanta o pagamento para continuar com a agenda, o agendamento online e a Sofia sem interrupção.`,
    };
  }
  const dia = Number(tipo.slice(-1));
  const restam = CARENCIA_DIAS - dia;
  // o momento exato do corte (o banco corta 3 dias após o vencimento, na hora)
  const corte = new Date(vencimento.getTime() + CARENCIA_DIAS * DIA_MS);
  const quandoCorta = `${corte.toLocaleDateString("pt-BR", { timeZone: FUSO })} às ${corte.toLocaleTimeString("pt-BR", { timeZone: FUSO, hour: "2-digit", minute: "2-digit" })}`;
  const prazo =
    restam === 0
      ? `Último dia da carência: em ${quandoCorta} a conta passa a perfil Vitrine (sem agenda).`
      : `${restam > 1 ? `Faltam ${restam} dias` : "Falta 1 dia"}: em ${quandoCorta} a conta passa a perfil Vitrine (sem agenda).`;
  return {
    assunto:
      restam === 0
        ? "Último dia: regularize sua assinatura do Brizu"
        : "Pagamento da assinatura do Brizu não identificado",
    mensagem: `Não identificamos o pagamento da assinatura do Brizu${loja}, vencida em ${data}. Você está na carência: a agenda no painel continua, mas o agendamento online está pausado. ${prazo}`,
  };
}

type LojaCobranca = {
  id: string;
  name: string | null;
  owner_id: string | null;
  plan_expires_at: string;
};

export async function enviarLembretesCobranca(
  agora = new Date(),
): Promise<{ verificadas: number; enviados: number; falhas: number; semCanal: number }> {
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  const desde = new Date(agora.getTime() - CARENCIA_DIAS * DIA_MS).toISOString();
  // um dia a mais: o aviso é por dia do calendário, não por 48 h exatas
  const ate = new Date(agora.getTime() + (AVISO_ANTES_DIAS + 1) * DIA_MS).toISOString();
  // em páginas (o PostgREST corta respostas grandes): nenhuma loja fica de fora
  const lojas: LojaCobranca[] = [];
  for (let pagina = 0; ; pagina++) {
    const { data, error } = await supabaseAdmin
      .from("shops")
      .select("id, name, owner_id, plan_expires_at")
      .neq("plan", "free")
      .or("plan_status.is.null,plan_status.in.(active,past_due)")
      .gt("plan_expires_at", desde)
      .lte("plan_expires_at", ate)
      .order("id")
      .range(pagina * 500, pagina * 500 + 499);
    if (error) throw new Error("lembretes_cobranca_consulta_falhou");
    const lote = (data ?? []) as unknown as LojaCobranca[];
    lojas.push(...lote);
    if (lote.length < 500) break;
  }
  const r = { verificadas: lojas.length, enviados: 0, falhas: 0, semCanal: 0 };
  const origem = (process.env.PUBLIC_SITE_URL || "https://brizu.com.br").replace(/\/+$/, "");

  for (const loja of lojas) {
    const vencimento = new Date(loja.plan_expires_at);
    const tipo = lembreteDevido(vencimento, agora);
    if (!tipo || !loja.owner_id) continue;

    // reserva antes de enviar, com o horário DESTA reserva (identifica quem
    // reservou e conta os 15 min de cada loja, não do início da rotina)
    const reservaEm = new Date().toISOString();
    const reserva = await supabaseAdmin
      .from("brizu_lembretes_cobranca" as never)
      .insert({
        shop_id: loja.id,
        tipo,
        vencimento: loja.plan_expires_at,
        reservado_em: reservaEm,
      } as never)
      .select("shop_id")
      .maybeSingle();
    if (reserva.error) {
      if ((reserva.error as { code?: string }).code !== "23505") {
        r.falhas++;
        continue;
      }
      // já existe: só retoma se NÃO foi entregue e a reserva está velha
      const retomada = await supabaseAdmin
        .from("brizu_lembretes_cobranca" as never)
        .update({ reservado_em: reservaEm } as never)
        .eq("shop_id" as never, loja.id as never)
        .eq("tipo" as never, tipo as never)
        .eq("vencimento" as never, loja.plan_expires_at as never)
        .eq("entregue" as never, false as never)
        .lt(
          "reservado_em" as never,
          new Date(Date.parse(reservaEm) - RESERVA_EXPIRA_MS).toISOString() as never,
        )
        .select("shop_id")
        .maybeSingle();
      if (retomada.error) r.falhas++;
      if (retomada.error || !retomada.data) continue;
    }

    // revalida a loja ANTES de enviar: se renovou (vencimento mudou) ou
    // cancelou desde a consulta, solta a própria reserva e não envia nada
    const { data: atual, error: erroAtual } = await supabaseAdmin
      .from("shops")
      .select("plan, plan_status, plan_expires_at")
      .eq("id", loja.id)
      .maybeSingle();
    const ainda = atual as {
      plan?: string | null;
      plan_status?: string | null;
      plan_expires_at?: string | null;
    } | null;
    const mesmaCobranca =
      !!ainda &&
      ainda.plan !== "free" &&
      (ainda.plan_status == null || ["active", "past_due"].includes(ainda.plan_status)) &&
      !!ainda.plan_expires_at &&
      Date.parse(ainda.plan_expires_at) === vencimento.getTime();
    if (erroAtual || !mesmaCobranca) {
      if (erroAtual) r.falhas++;
      await supabaseAdmin
        .from("brizu_lembretes_cobranca" as never)
        .delete()
        .eq("shop_id" as never, loja.id as never)
        .eq("tipo" as never, tipo as never)
        .eq("vencimento" as never, loja.plan_expires_at as never)
        .eq("entregue" as never, false as never)
        .eq("reservado_em" as never, reservaEm as never);
      continue;
    }

    const { assunto, mensagem } = textoDoLembrete(tipo, vencimento, loja.name, agora);
    const canais: string[] = [];
    try {
      const { data: dono } = await supabaseAdmin.auth.admin.getUserById(loja.owner_id);
      const email = dono?.user?.email;
      if (email) {
        const [{ sendEmail }, { renderTemplate }] = await Promise.all([
          import("@/lib/email/send.server"),
          import("@/lib/email/templates"),
        ]);
        const { html } = renderTemplate("billing-notice", {
          message: mensagem,
          link: `${origem}/planos`,
        });
        const envio = await sendEmail({
          to: email,
          subject: assunto,
          html,
          tags: [{ name: "tipo", value: tipo }],
        });
        if (envio.ok) canais.push("email");
      }
    } catch {
      // segue para o push
    }
    try {
      const { sendPushToUser } = await import("@/lib/push.server");
      const push = await sendPushToUser(loja.owner_id, {
        title: assunto,
        body: mensagem,
        url: "/planos",
      });
      if (push.sent > 0) canais.push("push");
    } catch {
      // sem push
    }

    if (canais.length === 0) {
      // dono sem e-mail/push ou provedor fora: registrado, mas não é erro da
      // rotina (senão uma loja sem contato a derrubaria todo dia)
      r.semCanal++;
      logger.warn("[lembretes-cobranca] nenhum canal entregou", { shopId: loja.id, tipo });
      // solta para a próxima execução tentar de novo — só a PRÓPRIA reserva
      // (se outra execução a retomou, o horário mudou e nada é apagado)
      await supabaseAdmin
        .from("brizu_lembretes_cobranca" as never)
        .delete()
        .eq("shop_id" as never, loja.id as never)
        .eq("tipo" as never, tipo as never)
        .eq("vencimento" as never, loja.plan_expires_at as never)
        .eq("entregue" as never, false as never)
        .eq("reservado_em" as never, reservaEm as never);
      continue;
    }
    const marca = await supabaseAdmin
      .from("brizu_lembretes_cobranca" as never)
      .update({ canais, entregue: true, entregue_em: new Date().toISOString() } as never)
      .eq("shop_id" as never, loja.id as never)
      .eq("tipo" as never, tipo as never)
      .eq("vencimento" as never, loja.plan_expires_at as never)
      .eq("entregue" as never, false as never)
      // só a PRÓPRIA reserva (se outra execução a retomou, ela marca a dela)
      .eq("reservado_em" as never, reservaEm as never)
      .select("shop_id")
      .maybeSingle();
    if (!marca.error && !marca.data) {
      // outra execução retomou a reserva enquanto este envio terminava
      logger.warn("[lembretes-cobranca] reserva retomada por outra execução", {
        shopId: loja.id,
        tipo,
      });
      continue;
    }
    if (marca.error) {
      // entregue, mas sem a marca: será retomado depois de 15 min (repetido)
      r.falhas++;
      logger.warn("[lembretes-cobranca] entrega não registrada", { shopId: loja.id, tipo });
      continue;
    }
    r.enviados++;
  }
  return r;
}
