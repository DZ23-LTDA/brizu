/**
 * Lembretes de cobrança ao dono da loja (decisão do dono, 2026-11-25):
 * 2 dias antes do vencimento e no 1º, 2º e 3º dia de atraso (a carência).
 * Passou a carência, a loja vira Vitrine (sem agenda).
 *
 * Rodam na rotina de cobrança (/api/public/hooks/billing-reconcile), às 09:00
 * e de novo às 10:00 de Brasília. A reserva, a entrega e a retomada são as de
 * envio-de-lembrete.server.ts.
 */
import { DEFAULT_TZ, diasCivis } from "@/lib/comum/datetime";
import {
  avisarDona,
  enviarUmaVez,
  RESERVA_EXPIRA_MS,
  type ResultadoDosLembretes,
} from "@/lib/financeiro/billing/envio-de-lembrete.server";
import { CARENCIA_DIAS } from "@/lib/financeiro/billing/trial";
import { origemDoSite } from "@/lib/config/publico";
import { supabaseAdmin } from "@/integrations/supabase/client.server";

type TipoLembrete = "vence_em_2_dias" | "atrasado_dia_1" | "atrasado_dia_2" | "atrasado_dia_3";

const DIA_MS = 24 * 3600 * 1000;
const FUSO = DEFAULT_TZ;
export { CARENCIA_DIAS, RESERVA_EXPIRA_MS };
/** Antecedência do lembrete antes do vencimento (dias). */
export const AVISO_ANTES_DIAS = 2;

/** Qual lembrete cabe agora para um vencimento (ou nenhum). */
export function lembreteDevido(vencimento: Date, agora: Date): TipoLembrete | null {
  const falta = vencimento.getTime() - agora.getTime();
  // antes do vencimento: pelo dia do calendário (rotina diária às 09:00 — um
  // vencimento às 09:05 daqui a 2 dias ainda recebe o aviso hoje)
  if (falta > 0)
    return diasCivis(agora, vencimento, FUSO) <= AVISO_ANTES_DIAS ? "vence_em_2_dias" : null;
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
    const dias = agora ? diasCivis(agora, vencimento, FUSO) : 2;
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

export async function enviarLembretesCobranca(agora = new Date()): Promise<ResultadoDosLembretes> {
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
  const r: ResultadoDosLembretes = {
    verificadas: lojas.length,
    enviados: 0,
    falhas: 0,
    semCanal: 0,
  };
  const origem = origemDoSite();

  for (const loja of lojas) {
    const vencimento = new Date(loja.plan_expires_at);
    const tipo = lembreteDevido(vencimento, agora);
    if (!tipo || !loja.owner_id) continue;

    await enviarUmaVez(
      { shopId: loja.id, tipo, vencimento: loja.plan_expires_at },
      // renovou (o vencimento mudou) ou cancelou desde a consulta: nada sai
      async () => {
        const { data: atual, error } = await supabaseAdmin
          .from("shops")
          .select("plan, plan_status, plan_expires_at")
          .eq("id", loja.id)
          .maybeSingle();
        if (error) return "erro";
        const mesmaCobranca =
          !!atual &&
          atual.plan !== "free" &&
          (atual.plan_status == null || ["active", "past_due"].includes(atual.plan_status)) &&
          !!atual.plan_expires_at &&
          Date.parse(atual.plan_expires_at) === vencimento.getTime();
        return mesmaCobranca ? "sim" : "nao";
      },
      async () => {
        const { assunto, mensagem } = textoDoLembrete(tipo, vencimento, loja.name, agora);
        const { renderTemplate } = await import("@/lib/email/templates");
        const { html, text } = renderTemplate("billing-notice", {
          message: mensagem,
          link: `${origem}/planos`,
        });
        return avisarDona(
          { shopId: loja.id, donaId: loja.owner_id! },
          tipo,
          { assunto, html, text },
          {
            titulo:
              tipo === "vence_em_2_dias"
                ? assunto
                : "Pagamento da assinatura do Brizu não identificado",
            texto: "Veja a situação da sua assinatura.",
          },
        );
      },
      r,
    );
  }
  return r;
}
