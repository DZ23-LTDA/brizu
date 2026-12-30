/**
 * Teste grátis: um e-mail no meio do período (15 dias antes do fim; teste de 30 dias, decisão da dona, 30/12/2026), um 3 dias
 * antes, um na véspera e um no dia em que termina (decisão da dona, 26/12/2026). São avisos do serviço, sem desconto nem urgência. O dia é o do calendário do estabelecimento, e o envio só sai entre 8h e 20h
 * no relógio dele. Rodam com a rotina de cobrança, às 09:00 e às 10:00 de Brasília; no Acre, valem as 8h da segunda.
 */
import { PLANS } from "@/data/planos";
import { TRIAL_DAYS } from "@/lib/financeiro/billing/trial";
import { formatBRLCents, priceFor } from "@/data/stripe-catalog";
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { diasCivis, fusoValido } from "@/lib/comum/datetime";
import { origemDoSite } from "@/lib/config/publico";
import {
  avisarDona,
  enviarUmaVez,
  type ResultadoDosLembretes,
} from "@/lib/financeiro/billing/envio-de-lembrete.server";
import { linkParaATelaDaLoja } from "@/lib/loja/link-para-a-tela";
import { textoDoRamo, type TextoDoRamo } from "@/lib/loja/ramos";

type TipoDoTeste = "teste_na_metade" | "teste_em_3_dias" | "teste_em_1_dia" | "teste_terminou";

const DIA_MS = 24 * 3600 * 1000;
const HORA_ABRE = 8;
const HORA_FECHA = 20;
/** Dias antes do fim em que sai o aviso do meio; o dia seguinte cobre a rodada perdida. */
const DIAS_DO_MEIO = Math.round(TRIAL_DAYS / 2);

const horaLocal = (d: Date, fuso: string) =>
  Number(
    new Intl.DateTimeFormat("en-US", { timeZone: fuso, hour: "2-digit", hourCycle: "h23" }).format(
      d,
    ),
  );

/** Qual aviso cabe agora. Rodada perdida: o dia seguinte ainda manda, com o número de dias certo no texto. */
export function avisoDoTeste(fim: Date, agora: Date, fuso: string): TipoDoTeste | null {
  const hora = horaLocal(agora, fuso);
  if (hora < HORA_ABRE || hora >= HORA_FECHA) return null;
  const dias = diasCivis(agora, fim, fuso);
  if (dias === DIAS_DO_MEIO || dias === DIAS_DO_MEIO - 1) return "teste_na_metade";
  if (dias === 3 || dias === 2) return "teste_em_3_dias";
  if (dias === 1) return "teste_em_1_dia";
  return dias === 0 || dias === -1 ? "teste_terminou" : null;
}

const textos = (doRamo: TextoDoRamo) => ({
  continua: doRamo(
    "Você ainda pode ver tudo, atender os horários já marcados, devolver valores aos clientes e exportar.",
  ),
  guardado: doRamo("Clientes, agenda e histórico continuam guardados. Nada é apagado."),
  muda: doRamo(
    "Sem um plano, seus clientes deixam de agendar online e você não cria horários, clientes nem vendas novas.",
  ),
});

/** Assunto e parágrafos do e-mail; o assunto também é o título do push. */
export function textoDoTeste(
  tipo: TipoDoTeste,
  fim: Date,
  agora: Date,
  fuso: string,
  nome: string | null,
  doRamo: TextoDoRamo,
): { assunto: string; paragrafos: string[] } {
  const { continua, guardado, muda } = textos(doRamo);
  const dias = diasCivis(agora, fim, fuso);
  const data = fim.toLocaleDateString("pt-BR", { timeZone: fuso });
  const hora = fim.toLocaleTimeString("pt-BR", {
    timeZone: fuso,
    hour: "2-digit",
    minute: "2-digit",
  });
  const de = nome ? ` de ${nome}` : "";
  if (tipo === "teste_terminou") {
    const acabou = fim.getTime() <= agora.getTime();
    const quando = !acabou ? "termina hoje" : dias === 0 ? "terminou hoje" : "terminou ontem";
    return {
      assunto: `Seu teste do Brizu ${quando}`,
      paragrafos: [
        `O teste grátis${de} ${acabou ? "terminou" : "termina"} em ${data}, às ${hora}.`,
        `${acabou ? "O que continua funcionando" : "O que continua funcionando depois disso"}: ${continua.charAt(0).toLowerCase()}${continua.slice(1)} ${guardado}`,
      ],
    };
  }
  const quando = dias === 1 ? "amanhã" : `em ${dias} dias`;
  const abertura = `O teste grátis${de} termina ${quando}, ${data}, às ${hora}.`;
  if (tipo === "teste_na_metade") {
    return {
      assunto: `Faltam ${dias} dias do seu teste do Brizu`,
      paragrafos: [
        abertura,
        doRamo(
          "Até lá, tudo continua liberado. Vale conferir se você já divulgou o seu link de agendamento aos clientes, registrou os atendimentos no caixa e olhou o financeiro.",
        ),
        guardado,
      ],
    };
  }
  if (tipo === "teste_em_1_dia") {
    return {
      assunto: `Seu teste do Brizu termina ${quando}`,
      paragrafos: [abertura, muda, guardado],
    };
  }
  const planos = PLANS.map(
    (p) => `${p.name} (${formatBRLCents(priceFor(p.id, "monthly").amountCents)} por mês)`,
  ).join(", ");
  return {
    assunto: `Seu teste do Brizu termina ${quando}`,
    paragrafos: [
      abertura,
      `O que muda: ${muda.charAt(0).toLowerCase()}${muda.slice(1)}`,
      `O que fica: ${continua.charAt(0).toLowerCase()}${continua.slice(1)} ${guardado}`,
      `Planos: ${planos}. Todos têm as mesmas funções; muda a quantidade de profissionais.`,
    ],
  };
}

/** O teste ainda é o que vale para este estabelecimento, com este fim? A resposta é a da regra do plano. */
async function testeVale(shopId: string, fim: string): Promise<"sim" | "nao" | "erro"> {
  const { data, error } = await supabaseAdmin.rpc("dz23_plan_state", { _shop_id: shopId });
  if (error) return "erro";
  const estado = data?.[0];
  // quem assinou, ganhou plano, cancelou ou foi suspenso sai daqui; quem teve o teste prorrogado também, com o fim antigo
  const soNoTeste =
    !!estado &&
    estado.tier === "free" &&
    estado.status === "active" &&
    Date.parse(estado.trial_ends_at ?? "") === Date.parse(fim);
  return soNoTeste ? "sim" : "nao";
}

export async function enviarLembretesDoTeste(agora = new Date()): Promise<ResultadoDosLembretes> {
  const lojas: Array<{
    id: string;
    name: string | null;
    owner_id: string | null;
    timezone: string | null;
    trial_ends_at: string | null;
    ramos: string[] | null;
  }> = [];
  for (let pagina = 0; ; pagina++) {
    const { data, error } = await supabaseAdmin
      .from("shops")
      .select("id, name, owner_id, timezone, trial_ends_at, ramos")
      .not("owner_id", "is", null)
      .gt("trial_ends_at", new Date(agora.getTime() - 2 * DIA_MS).toISOString())
      .lte("trial_ends_at", new Date(agora.getTime() + (DIAS_DO_MEIO + 1) * DIA_MS).toISOString())
      .order("id")
      .range(pagina * 500, pagina * 500 + 499);
    if (error) throw new Error("lembretes_do_teste_consulta_falhou");
    lojas.push(...data);
    if (data.length < 500) break;
  }
  const r: ResultadoDosLembretes = {
    verificadas: lojas.length,
    enviados: 0,
    falhas: 0,
    semCanal: 0,
  };
  const { renderTemplate } = await import("@/lib/email/templates");
  for (const loja of lojas) {
    const fim = new Date(loja.trial_ends_at!);
    const fuso = fusoValido(loja.timezone);
    const tipo = avisoDoTeste(fim, agora, fuso);
    if (!tipo) continue;
    await enviarUmaVez(
      { shopId: loja.id, tipo, vencimento: loja.trial_ends_at! },
      () => testeVale(loja.id, loja.trial_ends_at!),
      () => {
        const { assunto, paragrafos } = textoDoTeste(
          tipo,
          fim,
          agora,
          fuso,
          loja.name,
          textoDoRamo(loja.ramos),
        );
        const { html, text } = renderTemplate("trial-notice", {
          title: assunto,
          message: paragrafos.join("\n\n"),
          // no meio do teste o convite é usar o sistema, não escolher plano
          ...(tipo === "teste_na_metade"
            ? {
                link: `${origemDoSite()}${linkParaATelaDaLoja(loja.id, "hoje")}`,
                acao: "Abrir o painel",
              }
            : { link: `${origemDoSite()}/planos` }),
        });
        return avisarDona(
          { shopId: loja.id, donaId: loja.owner_id! },
          tipo,
          { assunto, html, text },
          {
            titulo: assunto,
            ...(tipo === "teste_na_metade"
              ? { texto: "Todos os recursos seguem liberados até o fim do teste.", tela: "hoje" }
              : { texto: "Veja o que muda e o que continua funcionando." }),
          },
          true,
        );
      },
      r,
    );
  }
  return r;
}
