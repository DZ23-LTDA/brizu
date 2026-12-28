/**
 * E-mail à dona e à sócia sobre a saída de alguém da equipe (20261124003521): quem pediu para excluir a conta e ainda tem
 * clientes marcados, e o valor que ficou para o estabelecimento devolver. Nem o motivo da saída nem dado de cliente.
 */
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { origemDoSite } from "@/lib/config/publico";
import { blocoDeLink, escapeHtml, layoutDoEmail, linhaDeLinkEmTexto } from "@/lib/email/layout";
import { sendEmail } from "@/lib/email/send.server";
import { formatarReais } from "@/lib/financeiro/pagamento-agendamento";
import { linkParaATelaDaLoja } from "@/lib/loja/link-para-a-tela";
import { logger } from "@/lib/infra/logger";

type AvisoDeSaida = {
  pedido_id: string;
  shop_id: string;
  loja: string;
  user_id: string;
  para: string;
} & (AvisoDeQuemSai | AvisoDeDevolucao);

type AvisoDeQuemSai = {
  momento: "entrada" | "perto_do_fim";
  quem: string;
  /** DD/MM/AAAA no relógio do estabelecimento */
  ate: string;
};
type AvisoDeDevolucao = {
  momento: "devolucao";
  clientes: number;
  valor_cents: number;
  /** a pendência mais nova: outra falha depois é outro aviso */
  desde: number;
};

const umaLinha = (texto: string) => texto.replace(/\s+/g, " ").trim().slice(0, 80);

/** Assunto, texto e HTML (puro: testado sem envio). */
export function montarAvisoDeSaida(
  aviso: { loja: string; shop_id: string } & (AvisoDeQuemSai | AvisoDeDevolucao),
): {
  subject: string;
  text: string;
  html: string;
} {
  const loja = umaLinha(aviso.loja);
  if (aviso.momento === "devolucao") {
    const um = aviso.clientes === 1;
    return carta(
      aviso.shop_id,
      um ? "Há um valor a devolver a um cliente" : "Há valores a devolver a clientes",
      `Um profissional saiu da equipe de ${loja}, e ${um ? "o horário de um cliente foi cancelado" : `os horários de ${aviso.clientes} clientes foram cancelados`}. O estabelecimento ainda precisa devolver ${formatarReais(aviso.valor_cents)}. Abra a tela Hoje e faça a devolução pelo aviso que aparece lá.`,
      "Ver as devoluções",
    );
  }
  const quem = umaLinha(aviso.quem);
  const pediu = `${quem}, da equipe de ${loja}, pediu para excluir a conta no Brizu e ainda tem clientes marcados.`;
  return aviso.momento === "entrada"
    ? carta(
        aviso.shop_id,
        `${quem} pediu para excluir a conta`,
        `${pediu} Remaneje esses horários até ${aviso.ate}.`,
        "Ver os horários",
      )
    : carta(
        aviso.shop_id,
        `O prazo de ${quem} termina em ${aviso.ate}`,
        `${pediu} O prazo para remanejar termina em ${aviso.ate}.`,
        "Ver os horários",
      );
}

function carta(shopId: string, titulo: string, frase: string, botao: string) {
  // o Hoje DESTE estabelecimento, mesmo para quem está sem sessão ou com outro aberto
  const link = `${origemDoSite()}${linkParaATelaDaLoja(shopId, "hoje")}`;
  return {
    subject: titulo,
    text: [titulo, frase, linhaDeLinkEmTexto(link, botao)].join("\n\n"),
    html: layoutDoEmail({
      titulo,
      corpo: `<p>${escapeHtml(frase)}</p>\n    ${blocoDeLink(link, botao)}`,
    }),
  };
}

/** Uma rodada: um aviso por pessoa, fechado só quando o provedor aceita. */
export async function avisarGestaoDasSaidas(): Promise<{ enviados: number; falhas: number }> {
  const { data, error } = await supabaseAdmin.rpc("brizu_pegar_avisos_de_saida");
  if (error) throw new Error("avisos_de_saida_indisponiveis");
  const r = { enviados: 0, falhas: 0 };
  for (const aviso of data as unknown as AvisoDeSaida[]) {
    const { ok } = await sendEmail({
      to: aviso.para,
      ...montarAvisoDeSaida(aviso),
      chaveDeIdempotencia: `saida:${aviso.pedido_id}:${aviso.shop_id}:${aviso.momento}:${aviso.user_id}${aviso.momento === "devolucao" ? `:${aviso.desde}` : ""}`,
    });
    const fechou =
      ok &&
      !(
        await supabaseAdmin.rpc("brizu_aviso_de_saida_enviado", {
          _pedido_id: aviso.pedido_id,
          _shop_id: aviso.shop_id,
          _momento: aviso.momento,
          _user_id: aviso.user_id,
        })
      ).error;
    if (fechou) r.enviados += 1;
    else {
      r.falhas += 1;
      logger.warn("[saida-da-equipe] aviso por e-mail não saiu", { pedido: aviso.pedido_id });
    }
  }
  return r;
}
