/**
 * Leituras do painel de Proteção de receita SEM o corte de 1.000 linhas (R63, lote 2).
 *
 * Antes: atendimentos e faltas do período vinham numa lista só e a taxa de falta saía do TAMANHO dela
 * (o servidor corta em 1.000: com mil atendimentos no mês a taxa errava sem aviso), e um erro de
 * leitura virava zero calado. Agora:
 *  - totais e por status vêm de CONTAGENS no banco (count exact, head: true);
 *  - os valores cobrados das faltas vêm de todas as páginas (cursor por data e id);
 *  - qualquer leitura que falhe LANÇA: a tela mostra "não foi possível carregar", nunca zero.
 */
import { lerTodasAsPaginas, type RespostaDaPagina } from "@/lib/comum/leitura-paginada";

/** O pedaço do cliente do Supabase de que estas leituras precisam (o do usuário, com a RLS). */
type Leitor = { from: (tabela: string) => any }; // eslint-disable-line @typescript-eslint/no-explicit-any

async function contar(
  db: Leitor,
  shopId: string,
  desde: string,
  status?: "no_show" | "completed",
): Promise<number> {
  let q = db
    .from("appointments")
    .select("id", { count: "exact", head: true })
    .eq("shop_id", shopId)
    .gte("starts_at", desde);
  if (status) q = q.eq("status", status);
  const { count, error } = await q;
  if (error || count === null || count === undefined) {
    throw new Error("Não foi possível contar os atendimentos.");
  }
  return count as number;
}

type Cobranca = {
  id: string;
  created_at: string;
  charge_amount: number | null;
  charge_status: string | null;
};

async function lerCobrancas(db: Leitor, shopId: string, desde: string): Promise<Cobranca[]> {
  const lido = await lerTodasAsPaginas<Cobranca>((depoisDe, tamanho) => {
    let q = db
      .from("barber_no_show_events")
      .select("id, created_at, charge_amount, charge_status")
      .eq("shop_id", shopId)
      .gte("created_at", desde);
    if (depoisDe) {
      q = q.or(
        `created_at.gt."${depoisDe.created_at}",and(created_at.eq."${depoisDe.created_at}",id.gt.${depoisDe.id})`,
      );
    }
    return q
      .order("created_at", { ascending: true })
      .order("id", { ascending: true })
      .limit(tamanho) as PromiseLike<RespostaDaPagina<Cobranca>>;
  });
  if (lido.tipo !== "ok") throw new Error("Não foi possível ler as cobranças de falta.");
  return lido.linhas;
}

export async function lerMetricasDeProtecao(db: Leitor, shopId: string, desde: string) {
  const [total, noShows, completed, eventos] = await Promise.all([
    contar(db, shopId, desde),
    contar(db, shopId, desde, "no_show"),
    contar(db, shopId, desde, "completed"),
    lerCobrancas(db, shopId, desde),
  ]);
  const noShowRate = total > 0 ? (noShows / total) * 100 : 0;
  const showRate = total > 0 ? (completed / total) * 100 : 0;
  const protectedRevenue = eventos.reduce((s, e) => s + Number(e.charge_amount ?? 0), 0);
  const recoveredRevenue = eventos
    .filter((e) => e.charge_status === "paid")
    .reduce((s, e) => s + Number(e.charge_amount ?? 0), 0);
  return {
    total,
    noShows,
    completed,
    noShowRate: Number(noShowRate.toFixed(1)),
    showRate: Number(showRate.toFixed(1)),
    protectedRevenue,
    recoveredRevenue,
  };
}
