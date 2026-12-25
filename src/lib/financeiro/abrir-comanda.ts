import { supabase } from "@/integrations/supabase/client";
import { mensagemDoErro, mensagemDoMotivo } from "@/lib/financeiro/comanda-acoes";
import { logger } from "@/lib/infra/logger";
import { hojeNaLoja, instanteNaLoja, somarDias } from "@/lib/shop-clock";

/** O que aconteceu ao pedir a comanda de um atendimento. */
export type ComandaDoAtendimento =
  | { ok: true; comandaId: string; situacao: "nova" | "ja_aberta" | "ja_fechada" }
  | { ok: false; mensagem: string; faltaValorFinal?: true };

/**
 * Abre a comanda DO atendimento (cliente, profissional e serviço pelo preço combinado) ou devolve a que
 * já existe. É a comanda ligada que faz o atendimento entrar uma vez só no financeiro: concluir e cobrar
 * não somam (migração 20261124003148).
 */
export async function abrirComandaDoAtendimento(
  shopId: string,
  appointmentId: string,
): Promise<ComandaDoAtendimento> {
  const { data, error } = await supabase.rpc("brizu_abrir_comanda_do_atendimento", {
    _shop_id: shopId,
    _appointment_id: appointmentId,
  });
  if (error) {
    logger.error("[comandas] abrir pelo atendimento falhou", error, { shopId, appointmentId });
    return { ok: false, mensagem: mensagemDoErro("abrir", error) };
  }
  const r = data?.[0];
  if (!r?.ok || !r.comanda_id) {
    return {
      ok: false,
      mensagem: mensagemDoMotivo("abrir", r?.reason),
      ...(r?.reason === "preco_a_confirmar" ? { faltaValorFinal: true } : {}),
    };
  }
  return {
    ok: true,
    comandaId: r.comanda_id,
    situacao: r.situacao === "ja_aberta" || r.situacao === "ja_fechada" ? r.situacao : "nova",
  };
}

export type AtendimentoSemComanda = {
  id: string;
  starts_at: string;
  client: { name: string } | null;
  service: { name: string } | null;
};

/**
 * Os atendimentos de hoje (dia da loja) que ainda não têm comanda viva: "Nova comanda" oferece ligar a
 * um deles, para a venda não entrar em dobro com a conclusão. `null` = não deu para conferir.
 */
export async function atendimentosDeHojeSemComanda(
  shopId: string,
  fuso: string,
): Promise<AtendimentoSemComanda[] | null> {
  const hoje = hojeNaLoja(new Date(), fuso);
  const { data: atendimentos, error } = await supabase
    .from("appointments")
    .select("id, starts_at, client:clients(name), service:services(name)")
    .eq("shop_id", shopId)
    .in("status", ["pending", "confirmed", "completed"])
    .gte("starts_at", instanteNaLoja(hoje, "00:00", fuso).toISOString())
    .lt("starts_at", instanteNaLoja(somarDias(hoje, 1), "00:00", fuso).toISOString())
    .order("starts_at", { ascending: true });
  if (error) {
    logger.error("[comandas] leitura dos atendimentos de hoje falhou", error, { shopId });
    return null;
  }
  if (!atendimentos?.length) return [];
  const { data: comandas, error: erroDasComandas } = await supabase
    .from("comandas")
    .select("appointment_id")
    .eq("shop_id", shopId)
    .in("status", ["open", "closed"])
    .in(
      "appointment_id",
      atendimentos.map((a) => a.id),
    );
  if (erroDasComandas) {
    logger.error("[comandas] leitura das comandas de hoje falhou", erroDasComandas, { shopId });
    return null;
  }
  const comComanda = new Set((comandas ?? []).map((c) => c.appointment_id));
  return atendimentos.filter((a) => !comComanda.has(a.id));
}
