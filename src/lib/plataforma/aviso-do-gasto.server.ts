import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { formatCents } from "@/lib/comum/format";
import { idFixo } from "@/lib/infra/id-fixo.server";
import { custosDeIa } from "@/lib/plataforma/custos-de-ia.server";
import { rotuloDia } from "@/lib/shop-clock";
import { mesDoTeto } from "@/lib/sofia/teto-da-ia";

const AVISO_DO_GASTO = "ia.gasto_do_estabelecimento";
const TRES_DIAS_MS = 3 * 24 * 60 * 60 * 1000;

/**
 * Avisa a super administração de quem chegou a 30% ou a 100% do que paga (REGRA_DO_GASTO). Um aviso por estabelecimento, mês
 * e nível, por mais vezes que a rotina rode. Sem estabelecimento de origem: ele não vê o que a plataforma gasta com ele.
 */
export async function avisarGastosDeIa(agora = new Date()): Promise<void> {
  // até o dia 3 confere também o mês que fechou: vale o gasto depois da última rotina dele, e a rotina pode ter falhado
  const meses = new Set([agora, new Date(agora.getTime() - TRES_DIAS_MS)].map(mesDoTeto));
  for (const mes of meses) {
    const { itens } = await custosDeIa(mes, agora);
    const nomeDoMes = rotuloDia(`${mes}-01`, { month: "long", year: "numeric" });
    const avisos = itens
      .filter((i) => i.nivel !== "normal")
      .map((i) => {
        // sem tarifa o WhatsApp não entra: o aviso não pode dizer que a soma o inclui
        const semTarifa = i.whatsapp.centavos === null;
        const oQue = semTarifa ? "IA" : "IA e WhatsApp";
        const incompleto = i.gasto.parcial || (semTarifa && i.whatsapp.mensagens > 0);
        const total = i.gasto.centavos + (i.whatsapp.centavos ?? 0);
        return {
          id: idFixo(`${AVISO_DO_GASTO}:${i.id}:${mes}:${i.nivel}`),
          kind: AVISO_DO_GASTO,
          severity: i.nivel === "prejuizo" ? "critical" : "warning",
          title:
            i.nivel === "prejuizo"
              ? `Estabelecimento gasta com ${oQue} tudo o que paga, ou mais`
              : `Gasto com ${oQue} pede atenção`,
          message: `${i.nome}: ${incompleto ? "pelo menos " : ""}${formatCents(total)} em ${nomeDoMes}; paga ${formatCents(i.pagaCentavos)} por mês, pelo plano.${semTarifa && i.whatsapp.mensagens > 0 ? " O WhatsApp não entrou na conta: tarifa não configurada." : ""} Veja em Custos de IA e WhatsApp.`,
        };
      });
    if (avisos.length === 0) continue;
    const { error } = await supabaseAdmin
      .from("platform_notifications")
      .upsert(avisos, { onConflict: "id", ignoreDuplicates: true });
    if (error) throw new Error(error.message);
  }
}
