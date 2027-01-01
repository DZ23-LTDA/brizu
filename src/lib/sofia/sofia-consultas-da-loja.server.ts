/**
 * Consultas da Sofia sobre a loja que somam ou escolhem entre muitas linhas. O servidor de dados corta
 * cada resposta em 1.000: aqui a conta é feita no banco ou a leitura vai até a última página, e leitura
 * que falha vira `{ error }`, nunca zero.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/integrations/supabase/types";
import { lerTudoPorId } from "@/lib/comum/leitura-paginada";
import { logger } from "@/lib/infra/logger";

/** O cliente da pessoa logada, com a RLS. */
type Leitor = SupabaseClient<Database>;

const DIA_MS = 86_400_000;
const FALHOU = { error: "Não foi possível consultar agora." };

function falha(oQue: string, erro: unknown) {
  logger.error(`[sofia] ${oQue} não lido`, erro);
  return FALHOU;
}

export async function resumoDaAgenda(db: Leitor, shopId: string, days: number) {
  const desde = new Date(Date.now() - days * DIA_MS).toISOString();
  const contar = async (status?: "no_show" | "completed") => {
    let q = db
      .from("appointments")
      .select("id", { count: "exact", head: true })
      .eq("shop_id", shopId)
      .gte("starts_at", desde);
    if (status) q = q.eq("status", status);
    const { count, error } = await q;
    if (error || count === null) throw error ?? new Error("sem contagem");
    return count;
  };
  try {
    const [total, noShows, completed] = await Promise.all([
      contar(),
      contar("no_show"),
      contar("completed"),
    ]);
    return {
      period_days: days,
      total,
      completed,
      no_shows: noShows,
      show_rate_pct: total ? Math.round(((total - noShows) / total) * 100) : 100,
    };
  } catch (e) {
    return falha("agenda", e);
  }
}

export async function clientesDaCategoria(
  db: Leitor,
  shopId: string,
  kind: "inactive" | "vip" | "at_risk",
) {
  if (kind === "vip") {
    // o banco ordena a base inteira; ordenar uma amostra no servidor daria outro "top 10"
    const { data, error } = await db
      .from("clients")
      .select("id, name, total_completed")
      .eq("shop_id", shopId)
      .order("total_completed", { ascending: false, nullsFirst: false })
      .order("id")
      .limit(10);
    if (error) return falha("clientes", error);
    // 3661: o telefone não sai pela leitura direta nem é enviado ao modelo (a descrição de query_clients diz isso)
    return (data ?? []).map((c) => ({
      id: c.id,
      name: c.name,
      visits: c.total_completed,
    }));
  }
  if (kind === "at_risk") {
    const { data, error } = await db
      .from("clients")
      .select("id, name, reliability_score, total_no_shows")
      .eq("shop_id", shopId)
      .lt("reliability_score", 60)
      .order("reliability_score")
      .order("id")
      .limit(20);
    if (error) return falha("clientes", error);
    return (data ?? []).map((c) => ({
      id: c.id,
      name: c.name,
      reliability_score: c.reliability_score,
      total_no_shows: c.total_no_shows,
    }));
  }
  const desde = new Date(Date.now() - 60 * DIA_MS).toISOString();
  const [recentes, fichas] = await Promise.all([
    lerTudoPorId<{ id: string; client_id: string | null }>(() =>
      db.from("appointments").select("id, client_id").eq("shop_id", shopId).gte("starts_at", desde),
    ),
    lerTudoPorId<{
      id: string;
      name: string;
      total_completed: number | null;
    }>(() =>
      db
        .from("clients")
        .select("id, name, total_completed")
        .eq("shop_id", shopId)
        .gt("total_completed", 0),
    ),
  ]);
  if (recentes.data === null) return falha("agendamentos recentes", recentes.error);
  if (fichas.data === null) return falha("clientes", fichas.error);
  const ativos = new Set(recentes.data.map((r) => r.client_id));
  return fichas.data
    .filter((c) => !ativos.has(c.id))
    .sort((a, b) => (b.total_completed ?? 0) - (a.total_completed ?? 0))
    .slice(0, 20)
    .map((c) => ({ id: c.id, name: c.name, visits: c.total_completed }));
}

export async function resumoDaFidelidade(db: Leitor, shopId: string) {
  const lido = await lerTudoPorId<{
    id: string;
    points: number | null;
    cashback_cents: number | null;
  }>(() => db.from("loyalty_accounts").select("id, points, cashback_cents").eq("shop_id", shopId));
  if (lido.data === null) return falha("fidelidade", lido.error);
  const pontos = lido.data.reduce((s, r) => s + (r.points ?? 0), 0);
  const centavos = lido.data.reduce((s, r) => s + (r.cashback_cents ?? 0), 0);
  return {
    clients_with_loyalty: lido.data.length,
    total_points: pontos,
    total_cashback_brl: centavos / 100,
  };
}
