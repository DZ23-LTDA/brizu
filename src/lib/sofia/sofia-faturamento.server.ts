/**
 * Faturamento pela Sofia: só a dona da loja (PLANO-BRIZU R24 C).
 *
 * Decisão do orquestrador (delegada pela dona, 2026-12-09): o gerente não vê
 * faturamento. As ferramentas query_financial e query_payments do chat
 * (src/routes/api/sofia/chat.ts) liam appointments e comandas pela RLS, e o
 * contexto "owner" do chat vale para dona, admin e gerente. Agora leem por RPCs
 * só da dona, que conferem a dona na MESMA instrução da leitura:
 *  - query_financial -> brizu_sofia_receita_atendimentos (migração 20261124002680);
 *  - query_payments  -> brizu_financeiro_pagamentos (2160/2180/3149, a mesma da
 *    tela de Pagamentos: soma de total_cents, que já é o líquido, quantas comandas e
 *    o sinal de comanda fechada sem data).
 * As duas trazem também refunded_brl, o que foi devolvido a clientes no período (online e
 * balcão, brizu_sofia_devolvido, 20261124003161), só quando houve devolução: o faturamento
 * não muda com ela, e a Sofia informa os dois.
 * Quem não é a dona recebe { info } com a frase fixa, sem número nenhum; erro
 * técnico vai para o log e a Sofia recebe uma frase, nunca a mensagem do banco.
 * Leitura pura: nada aqui grava.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/integrations/supabase/types-helpers";
import { limparTexto } from "@/lib/infra/limpar-dado-pessoal";

export const FATURAMENTO_SO_DA_DONA = "O faturamento é só da dona do estabelecimento.";
export const FATURAMENTO_INDISPONIVEL =
  "Não consegui consultar o faturamento agora. Tente de novo em instantes.";
export const PAGAMENTOS_COM_COMANDA_SEM_DATA =
  "O total de pagamentos está indisponível: há comanda fechada sem data de fechamento. Confira em Financeiro > Formas de pagamento.";

type Cliente = SupabaseClient<Database>;
type ErroDoBanco = { code?: string | null; message: string };

type RespostaNegada = { info: string } | { error: string };

const DIA_MS = 86_400_000;
const arredondar = (v: number) => Math.round(v * 100) / 100;

function negado(ferramenta: string, shopId: string, erro: ErroDoBanco): RespostaNegada {
  if (erro.code === "42501") return { info: FATURAMENTO_SO_DA_DONA };
  console.error(`[sofia] ${ferramenta} falhou`, {
    shop_id: shopId,
    codigo: erro.code ?? null,
    motivo: limparTexto(erro.message),
  });
  return { error: FATURAMENTO_INDISPONIVEL };
}

/** O que foi devolvido desde `desde`; objeto vazio quando não houve devolução. */
async function devolvido(
  supabase: Cliente,
  ferramenta: string,
  shopId: string,
  desde: string,
): Promise<{ refunded_brl?: number } | RespostaNegada> {
  const { data, error } = await supabase.rpc("brizu_sofia_devolvido", {
    _shop_id: shopId,
    _desde: desde,
  });
  if (error) return negado(ferramenta, shopId, error);
  const centavos = Number(data ?? Number.NaN);
  if (!Number.isFinite(centavos)) {
    return negado(ferramenta, shopId, { message: "resposta sem o devolvido" });
  }
  return centavos > 0 ? { refunded_brl: arredondar(centavos / 100) } : {};
}

type ReceitaAtendimentos = {
  period_days: number;
  completed: number;
  revenue_brl: number;
  avg_ticket_brl: number;
  refunded_brl?: number;
};

/** query_financial: atendimentos concluídos e receita nos últimos `days` dias. */
export async function receitaDosAtendimentos(
  supabase: Cliente,
  shopId: string,
  days: number,
  agora: number = Date.now(),
): Promise<ReceitaAtendimentos | RespostaNegada> {
  const desde = new Date(agora - days * DIA_MS).toISOString();
  const { data, error } = await supabase.rpc("brizu_sofia_receita_atendimentos", {
    _shop_id: shopId,
    _desde: desde,
  });
  if (error) return negado("query_financial", shopId, error);
  const linha = Array.isArray(data) ? data[0] : undefined;
  const completed = Number(linha?.concluidos);
  const revenue = Number(linha?.receita);
  if (!linha || !Number.isFinite(completed) || !Number.isFinite(revenue)) {
    return negado("query_financial", shopId, { message: "resposta sem a linha da soma" });
  }
  const volta = await devolvido(supabase, "query_financial", shopId, desde);
  if ("info" in volta || "error" in volta) return volta;
  return {
    ...volta,
    period_days: days,
    completed,
    revenue_brl: arredondar(revenue),
    avg_ticket_brl: completed ? arredondar(revenue / completed) : 0,
  };
}

type ResumoPagamentos = {
  period_days: number;
  comandas_closed: number;
  /** comandas, pacotes e clube */
  total_brl: number;
  /** só das comandas: dividir o total por elas daria um ticket falso */
  avg_ticket_per_comanda_brl: number;
  packages_sold?: number;
  packages_brl?: number;
  club_payments?: number;
  club_brl?: number;
  refunded_brl?: number;
  top_payment_method: string | null;
  /** partes por forma: a comanda paga em duas partes conta em duas; não somar para contar comandas */
  methods_breakdown: Record<string, number>;
};

type LinhaPagamento = { metodo: string | null; quantidade: number; liquido_cents: number };

/** query_payments: comandas fechadas, pacotes e clube nos últimos `days` dias, total e métodos. */
export async function resumoDosPagamentos(
  supabase: Cliente,
  shopId: string,
  days: number,
  agora: number = Date.now(),
): Promise<ResumoPagamentos | RespostaNegada> {
  const desde = new Date(agora - days * DIA_MS).toISOString();
  // o fim fica um minuto à frente: a RPC já corta em closed_at <= agora no banco
  const { data, error } = await supabase.rpc("brizu_financeiro_pagamentos", {
    _shop_id: shopId,
    _inicio: desde,
    _fim: new Date(agora + 60_000).toISOString(),
  });
  if (error) return negado("query_payments", shopId, error);
  const resposta = data as {
    linhas?: unknown;
    comandas?: unknown;
    pacotes?: unknown;
    pacotes_cents?: unknown;
    clube?: unknown;
    clube_cents?: unknown;
    fechada_sem_data?: string | null;
  } | null;
  if (!resposta || !Array.isArray(resposta.linhas)) {
    return negado("query_payments", shopId, { message: "resposta sem as linhas" });
  }
  // comanda fechada sem data: o total seria menor que o real; não dar número
  if (resposta.fechada_sem_data) {
    console.error("[sofia] query_payments indisponível", {
      shop_id: shopId,
      motivo: `comanda fechada sem data de fechamento (id ${resposta.fechada_sem_data})`,
    });
    return { info: PAGAMENTOS_COM_COMANDA_SEM_DATA };
  }
  const linhas = resposta.linhas as LinhaPagamento[];
  // a comanda paga em duas partes (online e no local) aparece em duas linhas: contam as comandas
  const comandas = Number(resposta.comandas ?? Number.NaN);
  if (!Number.isFinite(comandas)) {
    return negado("query_payments", shopId, { message: "resposta sem a contagem de comandas" });
  }
  // ausentes = banco sem a 20261124003520, que só soma comandas
  const [pacotes, pacotesCents, clube, clubeCents] = [
    resposta.pacotes,
    resposta.pacotes_cents,
    resposta.clube,
    resposta.clube_cents,
  ].map((n) => Number(n ?? 0)) as [number, number, number, number];
  if (![pacotes, pacotesCents, clube, clubeCents].every(Number.isFinite)) {
    return negado("query_payments", shopId, { message: "pacotes ou clube ilegíveis" });
  }
  let totalCents = 0;
  const methods: Record<string, number> = {};
  for (const l of linhas) {
    const quantidade = Number(l.quantidade);
    const liquido = Number(l.liquido_cents);
    if (!Number.isFinite(quantidade) || !Number.isFinite(liquido)) {
      return negado("query_payments", shopId, { message: "linha de pagamento ilegível" });
    }
    const metodo = l.metodo ?? "indefinido";
    methods[metodo] = (methods[metodo] ?? 0) + quantidade;
    totalCents += liquido;
  }
  const volta = await devolvido(supabase, "query_payments", shopId, desde);
  if ("info" in volta || "error" in volta) return volta;
  const totalBRL = totalCents / 100;
  const topMethod = Object.entries(methods).sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
  return {
    ...volta,
    period_days: days,
    comandas_closed: comandas,
    total_brl: arredondar(totalBRL),
    avg_ticket_per_comanda_brl: comandas
      ? arredondar((totalCents - pacotesCents - clubeCents) / 100 / comandas)
      : 0,
    ...(pacotes ? { packages_sold: pacotes, packages_brl: arredondar(pacotesCents / 100) } : {}),
    ...(clube ? { club_payments: clube, club_brl: arredondar(clubeCents / 100) } : {}),
    top_payment_method: topMethod,
    methods_breakdown: methods,
  };
}
