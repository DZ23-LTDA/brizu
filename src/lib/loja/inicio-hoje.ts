import { supabase } from "@/integrations/supabase/client";
import { toUiStatus } from "@/lib/appointment-status";
import { emAberto } from "@/lib/estados-agendamento";
import { lerTodasAsPaginas, type RespostaDaPagina } from "@/lib/comum/leitura-paginada";
import { instanteNaLoja, somarDias } from "@/lib/shop-clock";

// price: numeric do PostgREST pode chegar como texto; quem soma usa Number()
export type AtendimentoDeHoje = {
  id: string;
  starts_at: string;
  status: string;
  checked_in_at: string | null;
  price: number | string | null;
  professional_id: string | null;
  client: { name: string } | null;
  /** R61: quem é atendido, quando não é o dono da ficha */
  atendido_nome?: string | null;
  professional: { name: string } | null;
  service: { name: string } | null;
};

/**
 * Atendimentos da loja no dia `dia` (relógio da loja, `fuso`), de qualquer estado.
 * Quem pode ver o quê é decidido pela RLS. Lê por cursor (starts_at, id): o
 * PostgREST corta em 1000 linhas; página que falhe vira erro, nunca lista cortada.
 */
export async function lerAtendimentosDoDia(
  shopId: string,
  dia: string,
  fuso: string,
  cliente: typeof supabase = supabase,
): Promise<AtendimentoDeHoje[]> {
  const desde = instanteNaLoja(dia, "00:00", fuso).toISOString();
  const antesDe = instanteNaLoja(somarDias(dia, 1), "00:00", fuso).toISOString();
  const lido = await lerTodasAsPaginas<AtendimentoDeHoje>((depoisDe, tamanho) => {
    let q = cliente
      .from("appointments")
      .select(
        "id, starts_at, status, checked_in_at, price, professional_id, client_id, atendido_nome, client:clients(name), professional:professionals(name), service:services(name)",
      )
      .eq("shop_id", shopId)
      .gte("starts_at", desde)
      .lt("starts_at", antesDe);
    if (depoisDe) {
      q = q
        .gte("starts_at", depoisDe.starts_at)
        .or(
          `starts_at.gt."${depoisDe.starts_at}",and(starts_at.eq."${depoisDe.starts_at}",id.gt.${depoisDe.id})`,
        );
    }
    return q
      .order("starts_at", { ascending: true })
      .order("id", { ascending: true })
      .limit(tamanho) as unknown as PromiseLike<RespostaDaPagina<AtendimentoDeHoje>>;
  });
  if (lido.tipo !== "ok") throw new Error("Erro ao carregar os atendimentos de hoje");
  return lido.linhas;
}

/** Caixa do Dia do Início: só o que foi concluído. */
export function receitaConcluida(linhas: readonly AtendimentoDeHoje[]): number {
  return linhas
    .filter((a) => a.status === "completed")
    .reduce((soma, a) => soma + Number(a.price ?? 0), 0);
}

type GrupoDoProfissional = {
  chave: string;
  nome: string;
  atendimentos: AtendimentoDeHoje[];
};

const SEM_PROFISSIONAL = "Sem profissional";

/** Um grupo por profissional (por id: dois xarás não se misturam), em ordem de nome. */
export function agruparPorProfissional(
  linhas: readonly AtendimentoDeHoje[],
): GrupoDoProfissional[] {
  const grupos = new Map<string, GrupoDoProfissional>();
  for (const a of linhas) {
    const chave = a.professional_id ?? "";
    let grupo = grupos.get(chave);
    if (!grupo) {
      grupo = { chave, nome: a.professional?.name ?? SEM_PROFISSIONAL, atendimentos: [] };
      grupos.set(chave, grupo);
    }
    grupo.atendimentos.push(a);
  }
  for (const g of grupos.values())
    g.atendimentos.sort((a, b) => Date.parse(a.starts_at) - Date.parse(b.starts_at));
  return [...grupos.values()].sort((a, b) =>
    !a.chave ? 1 : !b.chave ? -1 : a.nome.localeCompare(b.nome, "pt-BR"),
  );
}

/** Onde cai a marca "Agora": antes do primeiro que ainda não começou. */
export function posicaoDoAgora(atendimentos: readonly AtendimentoDeHoje[], agora: Date): number {
  const i = atendimentos.findIndex((a) => Date.parse(a.starts_at) > agora.getTime());
  return i === -1 ? atendimentos.length : i;
}

const conta = (n: number, um: string, varios: string) => `${n} ${n === 1 ? um : varios}`;

/**
 * "4 hoje: 1 a vir, 1 sem registro, 1 chegou, 1 concluído". Cancelado fica fora
 * do total e aparece no fim. "Sem registro": passou da hora, ainda em aberto e
 * sem chegada.
 */
export function resumoDoDia(linhas: readonly AtendimentoDeHoje[], agora: Date): string {
  const n = { aVir: 0, semRegistro: 0, chegou: 0, concluido: 0, falta: 0, cancelado: 0 };
  for (const a of linhas) {
    const ui = toUiStatus(a.status, a.checked_in_at);
    if (ui === "arrived") n.chegou++;
    else if (ui === "completed") n.concluido++;
    else if (ui === "no_show") n.falta++;
    else if (ui === "canceled") n.cancelado++;
    else if (emAberto(a.status) && Date.parse(a.starts_at) <= agora.getTime()) n.semRegistro++;
    else n.aVir++;
  }
  const partes = [
    n.aVir && `${n.aVir} a vir`,
    n.semRegistro && `${n.semRegistro} sem registro`,
    n.chegou && conta(n.chegou, "chegou", "chegaram"),
    n.concluido && conta(n.concluido, "concluído", "concluídos"),
    n.falta && conta(n.falta, "falta", "faltas"),
  ].filter(Boolean);
  const total = linhas.length - n.cancelado;
  const base = partes.length ? `${total} hoje: ${partes.join(", ")}` : `${total} hoje`;
  return n.cancelado ? `${base} (${conta(n.cancelado, "cancelado", "cancelados")})` : base;
}
