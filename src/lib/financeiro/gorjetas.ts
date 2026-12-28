import { supabase } from "@/integrations/supabase/client";
import { mensagemDeErroParaTela } from "@/lib/comum/mensagem-de-erro";
import { centavosDoCampo } from "@/lib/financeiro/dinheiro";
import type { Formas } from "@/lib/financeiro/formas-de-pagamento";
import { rotuloMetodoPagamento } from "@/lib/financeiro/metodo-pagamento";
import { formatarReais } from "@/lib/financeiro/pagamento-agendamento";
import { resumoDoErro } from "@/lib/infra/resumo-do-erro";

/**
 * Gorjeta que passou pelo caixa (migração 20261124003483). É do profissional: nunca entra na conta da comanda nem em
 * receita. O banco decide quem vê, quem entrega e quando se desfaz; aqui ficam as frases e as chamadas.
 */

/** Uma linha do que a pessoa está digitando ao fechar a comanda. */
export type ParteDaGorjeta = { profissional: string; forma: string; valor: string };
/** Do jeito que o banco recebe. */
export type GorjetaDoFechamento = { profissional: string; forma: string; valor_cents: number };

export type GorjetaDaComanda = {
  id: string;
  nome: string;
  centavos: number;
  forma: string;
  devolvida: boolean;
  /** já está com o profissional; nulo para quem não vê a entrega */
  entregue: boolean | null;
};

type NaoDesfaz = "CAIXA_FECHADO" | "OUTRO_DIA" | "JA_DEVOLVIDA";

export type GorjetasDaLoja = {
  a_entregar: {
    profissional_id: string;
    nome: string;
    na_equipe: boolean;
    total_cents: number;
    gorjetas: { id: string; valor_cents: number; forma: string; registrada_em: string }[];
  }[];
  entregues: {
    id: string;
    nome: string;
    valor_cents: number;
    forma: string;
    entregue_em: string;
    entregue_por: string | null;
    nao_desfaz: NaoDesfaz | null;
  }[];
};

export type MinhasGorjetas = {
  a_receber_cents: number;
  gorjetas: {
    id: string;
    valor_cents: number;
    registrada_em: string;
    entregue_em: string | null;
    devolvida: boolean;
  }[];
};

/** O banco aceita até 500 por entrega. */
export const MAXIMO_POR_ENTREGA = 500;

export const TEXTOS_DA_GORJETA = {
  naMao: "Se o cliente deu em dinheiro direto na mão do profissional, não precisa registrar.",
  recusada: "A comanda não foi fechada: confira o profissional e o valor da gorjeta.",
  semCaixa:
    "A comanda não foi fechada: abra o caixa para registrar gorjeta em dinheiro. Se ela foi direto para a mão do profissional, tire a linha da gorjeta.",
  saiDoEstabelecimento:
    "A gorjeta já foi entregue ao profissional: o valor devolvido sai do estabelecimento.",
  dinheiro: "O dinheiro sai da gaveta: o caixa precisa estar aberto.",
  outras: "Não mexe na gaveta. Faça o Pix ou o estorno da maquininha antes de registrar aqui.",
  servicoSim:
    "A devolução do serviço foi registrada, mas a da gorjeta não. Devolva a gorjeta na lista de gorjetas desta comanda.",
  naoDesfaz: {
    CAIXA_FECHADO: "O caixa desta entrega já fechou: não é mais possível desfazer.",
    OUTRO_DIA: "Só é possível desfazer no mesmo dia.",
    JA_DEVOLVIDA: "Esta gorjeta já foi devolvida ao cliente.",
  } satisfies Record<NaoDesfaz, string>,
};

export function gorjetasDasPartes(
  partes: readonly ParteDaGorjeta[],
): { gorjetas: GorjetaDoFechamento[] } | { erro: string } {
  const gorjetas: GorjetaDoFechamento[] = [];
  for (const p of partes) {
    if (!p.profissional) return { erro: "Escolha de quem é a gorjeta." };
    if (!p.forma) return { erro: "Escolha como a gorjeta entrou." };
    const centavos = centavosDoCampo(p.valor);
    if (centavos === null || !Number.isFinite(centavos) || centavos <= 0) {
      return { erro: "Informe o valor da gorjeta, no formato 1.234,56, ou tire a linha." };
    }
    gorjetas.push({ profissional: p.profissional, forma: p.forma, valor_cents: centavos });
  }
  return { gorjetas };
}

/** Quanto cobrar em cada forma que tem gorjeta. `venda` nula: a tela não sabe a conta (cupom). */
export function frasesDoTotalComGorjeta(
  venda: Formas | null,
  gorjetas: readonly GorjetaDoFechamento[],
): string[] {
  const porForma = new Map<string, number>();
  for (const g of gorjetas) porForma.set(g.forma, (porForma.get(g.forma) ?? 0) + g.valor_cents);
  return [...porForma].map(([forma, gorjeta]) => {
    const rotulo = rotuloMetodoPagamento(forma);
    if (!venda) return `${rotulo}: ${formatarReais(gorjeta)} de gorjeta, além da conta`;
    const conta = venda[forma] ?? 0;
    return conta > 0
      ? `${rotulo}: ${formatarReais(conta + gorjeta)} (${formatarReais(conta)} + ${formatarReais(gorjeta)} de gorjeta)`
      : `${rotulo}: ${formatarReais(gorjeta)} de gorjeta`;
  });
}

/** Nulo para quem não é dona nem sócia: a tela não mostra a lista. */
export async function lerGorjetasDaLoja(loja: string): Promise<GorjetasDaLoja | null> {
  const { data, error } = await supabase.rpc("brizu_gorjetas_da_loja", { _shop_id: loja });
  if (error?.code === "42501") return null;
  if (error) throw error;
  return data as unknown as GorjetasDaLoja;
}

export async function lerMinhasGorjetas(loja: string): Promise<MinhasGorjetas> {
  const { data, error } = await supabase.rpc("brizu_minhas_gorjetas", { _shop_id: loja });
  if (error) throw error;
  return data as unknown as MinhasGorjetas;
}

export async function lerGorjetasDoCaixa(sessao: string) {
  const { data, error } = await supabase.rpc("brizu_gorjetas_do_caixa", { _session_id: sessao });
  if (error) throw error;
  return data as unknown as { entrou_cents: number; saiu_cents: number };
}

type Resposta = { ok: true } | { ok: false; mensagem: string };

const RECUSAS: Record<string, string> = {
  CAIXA_FECHADO: "O caixa está fechado. Abra o caixa ou escolha outra forma.",
  FORMA_INVALIDA: "Escolha a forma.",
  MUDOU: "A lista mudou, e nada foi registrado. Confira os valores e tente de novo.",
  NAO_ENTREGUE: "Esta entrega já foi desfeita.",
};

async function responder(
  chamada: PromiseLike<{ data: unknown; error: { code?: string; message: string } | null }>,
  falhou: string,
  recusas: Record<string, string> = RECUSAS,
): Promise<Resposta> {
  try {
    const { data, error } = await chamada;
    if (error) {
      if (/shop_is_read_only/.test(error.message)) {
        return { ok: false, mensagem: mensagemDeErroParaTela(error) };
      }
      if (error.code === "42501") {
        return { ok: false, mensagem: "Só a dona e a sócia podem fazer isso." };
      }
      console.error("[gorjetas] chamada recusada", { motivo: resumoDoErro(error) });
      return { ok: false, mensagem: falhou };
    }
    const r = data as { ok?: boolean; code?: string } | null;
    if (r?.ok) return { ok: true };
    return { ok: false, mensagem: recusas[r?.code ?? ""] ?? falhou };
  } catch {
    return { ok: false, mensagem: falhou };
  }
}

/** Todas ou nenhuma. Repetir o mesmo pedido não entrega de novo. */
export function entregarGorjetas(loja: string, ids: string[], forma: string): Promise<Resposta> {
  return responder(
    supabase.rpc("brizu_entregar_gorjetas", { _shop_id: loja, _ids: ids, _forma: forma }),
    "Não foi possível confirmar a entrega. Tente de novo: ela não é registrada duas vezes.",
  );
}

export function desfazerEntrega(id: string): Promise<Resposta> {
  return responder(
    supabase.rpc("brizu_desfazer_entrega_da_gorjeta", { _gorjeta_id: id }),
    "Não foi possível desfazer agora. Tente de novo.",
    { ...RECUSAS, ...TEXTOS_DA_GORJETA.naoDesfaz },
  );
}

/** Repetir não devolve de novo. */
export function devolverGorjeta(id: string, forma: string): Promise<Resposta> {
  return responder(
    supabase.rpc("brizu_devolver_gorjeta", { _gorjeta_id: id, _forma: forma }),
    "Não foi possível confirmar a devolução. Tente de novo: ela não é registrada duas vezes.",
  );
}
