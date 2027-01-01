import { supabase } from "@/integrations/supabase/client";
import { mensagemDeErroParaTela } from "@/lib/comum/mensagem-de-erro";
import { centavosDoCampo } from "@/lib/financeiro/dinheiro";
import { formatarReais } from "@/lib/financeiro/pagamento-agendamento";
import { resumoDoErro } from "@/lib/infra/resumo-do-erro";

/**
 * Mais de uma forma de pagamento na mesma comanda (migração 20261124003465). O banco confere a soma e grava; aqui ficam
 * a conta que a tela mostra enquanto a pessoa digita e as frases.
 */

export const FORMAS_DO_BALCAO = ["cash", "pix", "credit", "debit", "other"];

/** Uma linha do que a pessoa está digitando. */
export type Parte = { forma: string; valor: string };
/** Centavos por forma, do jeito que o banco recebe. */
export type Formas = Record<string, number>;

function centavosDaParte(valor: string): number {
  const lido = centavosDoCampo(valor);
  return lido !== null && Number.isFinite(lido) && lido > 0 ? lido : 0;
}

/** Quanto ainda falta pôr em alguma forma; negativo quando passou. */
export function restaDistribuir(partes: readonly Parte[], falta: number): number {
  return falta - partes.reduce((soma, p) => soma + centavosDaParte(p.valor), 0);
}

/** Quanto do que foi digitado está nesta forma. */
export function somaDaForma(partes: readonly Parte[], forma: string): number {
  return partes.reduce((soma, p) => soma + (p.forma === forma ? centavosDaParte(p.valor) : 0), 0);
}

export function fraseDoResto(resta: number): string {
  if (resta > 0) return `Falta distribuir ${formatarReais(resta)}.`;
  if (resta < 0) return `As formas têm ${formatarReais(-resta)} a mais.`;
  return "As formas somam o valor a receber.";
}

/** `falta` nula: a tela não sabe a conta (cupom), e quem confere é o banco. */
export function formasDasPartes(
  partes: readonly Parte[],
  falta: number | null,
): { formas: Formas } | { erro: string } {
  const formas: Formas = {};
  for (const p of partes) {
    if (!p.forma) return { erro: "Escolha a forma de pagamento de cada parte." };
    const centavos = centavosDaParte(p.valor);
    if (!centavos) return { erro: "Informe o valor de cada forma, no formato 1.234,56." };
    formas[p.forma] = (formas[p.forma] ?? 0) + centavos;
  }
  const resta = falta === null ? 0 : restaDistribuir(partes, falta);
  return resta === 0 ? { formas } : { erro: fraseDoResto(resta) };
}

export const faltaEmDinheiro = (centavos: number) =>
  `Faltam ${formatarReais(centavos)} em dinheiro.`;

/** O troco do que foi recebido em dinheiro. Só aparece na tela: não vai ao banco. */
export function trocoDe(
  recebido: string,
  emDinheiro: number,
): { troco: number } | { falta: number } | null {
  const lido = centavosDoCampo(recebido);
  if (lido === null || !Number.isFinite(lido)) return null;
  return lido >= emDinheiro ? { troco: lido - emDinheiro } : { falta: emDinheiro - lido };
}

export type ContaDoBanco = { total: number; falta: number; cupomErro: string | null };

/** A conta certa que o banco manda junto da recusa `formas_nao_somam`. */
export function contaDaRecusa(erro: {
  message: string;
  details?: string | null;
}): ContaDoBanco | null {
  if (!/formas_nao_somam/.test(erro.message)) return null;
  try {
    const d = JSON.parse(erro.details ?? "") as Record<string, unknown>;
    if (!Number.isInteger(d.total_cents) || !Number.isInteger(d.falta_cents)) return null;
    return {
      total: d.total_cents as number,
      falta: d.falta_cents as number,
      cupomErro: typeof d.cupom_erro === "string" ? d.cupom_erro : null,
    };
  } catch {
    return null;
  }
}

export type NaoCorrige =
  | "COMANDA_NAO_FECHADA"
  | "SEM_RECEITA"
  | "TUDO_ONLINE"
  | "TEM_DEVOLUCAO"
  | "CAIXA_FECHADO"
  | "OUTRO_DIA";

export const POR_QUE_NAO_CORRIGE: Record<NaoCorrige, string> = {
  COMANDA_NAO_FECHADA: "Esta comanda não está mais fechada. Atualize a tela.",
  SEM_RECEITA: "Esta comanda não teve cobrança.",
  TUDO_ONLINE: "Esta comanda foi paga toda pela internet.",
  TEM_DEVOLUCAO:
    "Esta comanda tem devolução ao cliente. Desfaça a devolução para corrigir a forma.",
  CAIXA_FECHADO: "O caixa desta venda já fechou: não é mais possível corrigir a forma.",
  OUTRO_DIA: "Só é possível corrigir a forma no dia da venda.",
};

export type CorrecaoFeita = { ok: true } | { ok: false; mensagem: string };

/** Troca só a forma. Repetir o mesmo pedido não muda nada nem grava outro registro. */
export async function corrigirFormas(comandaId: string, formas: Formas): Promise<CorrecaoFeita> {
  return lerCorrecao(
    await supabase.rpc("brizu_corrigir_formas", { _comanda_id: comandaId, _formas: formas }),
    POR_QUE_NAO_CORRIGE,
  );
}

/** A resposta do banco, na comanda e no pacote. */
export function lerCorrecao(
  { data, error }: { data: unknown; error: { code?: string; message: string } | null },
  porQue: Record<string, string>,
): CorrecaoFeita {
  if (error) {
    if (/shop_is_read_only/.test(error.message)) {
      return { ok: false, mensagem: mensagemDeErroParaTela(error) };
    }
    if (error.code === "42501") {
      return { ok: false, mensagem: "Você não tem permissão para corrigir a forma aqui." };
    }
    console.error("[formas] corrigir a forma falhou", { motivo: resumoDoErro(error) });
    return { ok: false, mensagem: "Não foi possível corrigir a forma. Tente de novo." };
  }
  const r = data as { ok?: boolean; code?: string; falta_cents?: number } | null;
  if (r?.ok) return { ok: true };
  if (r?.code === "SOMA_DIFERENTE" && r.falta_cents) {
    return { ok: false, mensagem: `As formas precisam somar ${formatarReais(r.falta_cents)}.` };
  }
  return {
    ok: false,
    mensagem: porQue[r?.code ?? ""] ?? "Não foi possível corrigir a forma. Tente de novo.",
  };
}
