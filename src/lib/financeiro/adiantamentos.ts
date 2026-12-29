import { supabase } from "@/integrations/supabase/client";
import { mensagemDeErroParaTela } from "@/lib/comum/mensagem-de-erro";
import { ComissoesMudaram } from "@/lib/financeiro/comissoes";

/**
 * Adiantamento: comissão paga antes ao profissional (migração 20261124003547). Não é despesa. O banco decide quem vê, quem dá e
 * quanto dá para descontar; aqui ficam as frases e as chamadas. O vale-presente do cliente é outra coisa: vale-presente.ts.
 */

export const FORMAS_DO_ADIANTAMENTO = ["cash", "pix", "other"] as const;
export type FormaDoAdiantamento = (typeof FORMAS_DO_ADIANTAMENTO)[number];
/** O mesmo teto do banco: R$ 100.000,00. */
export const MAXIMO_DO_ADIANTAMENTO = 10_000_000;

export type Adiantamento = {
  id: string;
  valor_cents: number;
  forma: FormaDoAdiantamento;
  dado_em: string;
  /** O que já saiu do adiantamento: desconto, devolução ou encerramento. */
  baixado_cents: number;
  cancelado_em: string | null;
  cancelado_motivo: string | null;
};
export type BaixaDeAdiantamento = {
  id: string;
  tipo: "comissao" | "devolvido" | "sem_receber";
  valor_cents: number;
  motivo: string | null;
  em: string;
};
export type AdiantamentosDoProfissional = {
  profissional_id: string;
  nome: string;
  na_equipe: boolean;
  saldo_cents: number;
  pendente_cents: number;
  /** O que a dona decidiu não cobrar, somado desde sempre. */
  nao_cobrado_cents: number;
  adiantamentos: (Adiantamento & { dado_por: string | null })[];
  baixas: BaixaDeAdiantamento[];
};
export type MeusAdiantamentos = {
  saldo_cents: number;
  adiantamentos: Adiantamento[];
  baixas: BaixaDeAdiantamento[];
};

export const TEXTOS_DO_ADIANTAMENTO = {
  // sempre o mesmo: qualquer variação diria quanto há na gaveta antes da contagem
  dinheiro: "Confira se há esse dinheiro no caixa.",
  outras: "Não mexe na gaveta. Faça o pagamento antes de registrar aqui.",
  passaDaComissao: "O adiantamento passa da comissão pendente. O que sobrar fica para as próximas.",
  volta: "O valor volta para o caixa aberto agora. Confira se o dinheiro foi devolvido.",
  voltaPorFora: "Não mexe no caixa. Combine a devolução com o profissional.",
};

export const SAIDAS_DO_ADIANTAMENTO = [
  {
    id: "dinheiro",
    rotulo: "Devolveu em dinheiro",
    explica: "O valor entra no caixa aberto agora. Confira se o dinheiro foi entregue.",
  },
  {
    id: "outra",
    rotulo: "Devolveu por Pix ou transferência",
    explica: "Não mexe no caixa. Confira se o valor chegou.",
  },
  {
    id: "sem_receber",
    rotulo: "Não vou cobrar",
    explica:
      "O que falta deixa de ser cobrado e não mexe no caixa. Este valor não entra como despesa. Fale com seu contador.",
  },
] as const;
export type SaidaDoAdiantamento = (typeof SAIDAS_DO_ADIANTAMENTO)[number]["id"];

export const ROTULO_DA_BAIXA: Record<BaixaDeAdiantamento["tipo"], string> = {
  comissao: "Desconto na comissão",
  devolvido: "Devolvido",
  sem_receber: "Não cobrado",
};

/** Desconto proposto: o adiantamento inteiro, até o total das comissões. */
export function descontoProposto(saldo: number, total: number): number {
  return Math.max(0, Math.min(saldo, total));
}

export function situacaoDoAdiantamento(v: Adiantamento): string {
  if (v.cancelado_em) return "Cancelado";
  if (v.baixado_cents === 0) return "Em aberto";
  return v.baixado_cents < v.valor_cents ? "Acertado em parte" : "Acertado";
}

export async function lerAdiantamentosDaEquipe(
  loja: string,
): Promise<AdiantamentosDoProfissional[]> {
  const { data, error } = await supabase.rpc("brizu_adiantamentos_da_equipe", { _shop_id: loja });
  if (error) throw error;
  return data as unknown as AdiantamentosDoProfissional[];
}

export async function lerMeusAdiantamentos(loja: string): Promise<MeusAdiantamentos> {
  const { data, error } = await supabase.rpc("brizu_meus_adiantamentos", {
    _shop_id: loja,
  });
  if (error) throw error;
  return data as unknown as MeusAdiantamentos;
}

export async function lerAdiantamentosDoCaixa(sessao: string) {
  const { data, error } = await supabase.rpc("brizu_adiantamentos_no_caixa", {
    _session_id: sessao,
  });
  if (error) throw error;
  return data as unknown as { saiu_cents: number; voltou_cents: number };
}

const RECUSAS: Record<string, string> = {
  CAIXA_FECHADO: "O caixa está fechado. Abra o caixa para mexer com dinheiro.",
  FORMA_INVALIDA: "Escolha a forma.",
  VALOR_INVALIDO: "Informe um valor maior que zero, até R$ 100.000,00.",
  PROFISSIONAL_INVALIDO: "Este profissional não está mais na equipe. Atualize a página.",
  MUDOU: "Um adiantamento já foi registrado por esta janela. Feche e confira a lista.",
  MOTIVO_INVALIDO: "Escreva o motivo, com até 300 letras.",
  JA_CANCELADO: "Este adiantamento já foi cancelado.",
  JA_ACERTADO: "Este adiantamento já foi acertado, inteiro ou em parte: não dá mais para cancelar.",
  SALDO_MUDOU:
    "O valor em aberto mudou e nada foi registrado. Feche, confira a lista e tente de novo.",
};

/** A frase da recusa, ou nulo quando deu certo. */
async function responder(
  chamada: PromiseLike<{ data: unknown; error: { code?: string; message: string } | null }>,
  falhou: string,
): Promise<string | null> {
  try {
    const { data, error } = await chamada;
    if (error) {
      if (/shop_is_read_only/.test(error.message)) return mensagemDeErroParaTela(error);
      if (error.code === "42501") return "Só a dona e a sócia podem fazer isso.";
      console.error("[adiantamentos] chamada recusada", { motivo: error.message });
      return falhou;
    }
    const r = data as { ok?: boolean; code?: string } | null;
    return r?.ok ? null : (RECUSAS[r?.code ?? ""] ?? falhou);
  } catch {
    return falhou;
  }
}

/** Repetir com a mesma `chave` não registra outro. */
export function darAdiantamento(
  loja: string,
  adiantamento: {
    profissional: string;
    centavos: number;
    forma: FormaDoAdiantamento;
    chave: string;
  },
): Promise<string | null> {
  return responder(
    supabase.rpc("brizu_dar_adiantamento", {
      _shop_id: loja,
      _profissional_id: adiantamento.profissional,
      _valor_cents: adiantamento.centavos,
      _forma: adiantamento.forma,
      _chave: adiantamento.chave,
    }),
    "Não foi possível confirmar o adiantamento. Tente de novo: ele não é registrado duas vezes.",
  );
}

export function cancelarAdiantamento(id: string, motivo: string): Promise<string | null> {
  return responder(
    supabase.rpc("brizu_cancelar_adiantamento", { _adiantamento_id: id, _motivo: motivo }),
    "Não foi possível confirmar o cancelamento. Tente de novo.",
  );
}

/** Encerra o que não vai sair de comissão. Repetir é recusado: o saldo já terá mudado. */
export function encerrarAdiantamento(
  loja: string,
  p: {
    profissional: string;
    saida: SaidaDoAdiantamento;
    centavos: number;
    saldo: number;
    motivo: string;
  },
): Promise<string | null> {
  return responder(
    supabase.rpc("brizu_encerrar_adiantamento", {
      _shop_id: loja,
      _profissional_id: p.profissional,
      _tipo: p.saida === "sem_receber" ? "sem_receber" : "devolvido",
      _valor_cents: p.centavos,
      _saldo_cents: p.saldo,
      _motivo: p.motivo,
      ...(p.saida === "sem_receber" ? {} : { _forma: p.saida === "dinheiro" ? "cash" : "other" }),
    }),
    "Não foi possível confirmar. Confira a lista antes de tentar de novo: nada é registrado duas vezes.",
  );
}

/** O pagamento como a tela o mostrou. Se a conta mudou no banco, nada é pago. */
export type PagamentoComAdiantamento = {
  profissional: string;
  nome: string;
  quantidade: number;
  total: number;
  saldo: number;
  /** questionadas e com dinheiro devolvido, já em frase */
  avisos?: string;
} & ({ ate: string } | { comissoes: string[] });

function pedirPagamento(loja: string, p: PagamentoComAdiantamento, desconto: number) {
  return supabase.rpc("brizu_pagar_comissoes_com_adiantamento", {
    _shop_id: loja,
    _profissional_id: p.profissional,
    _quantidade: p.quantidade,
    _total_cents: p.total,
    _saldo_cents: p.saldo,
    _desconto_cents: desconto,
    ...("ate" in p ? { _ate: p.ate } : { _comissoes: p.comissoes }),
  });
}

/** Alguém deu um adiantamento depois de a tela ler que não havia nenhum: nada foi pago. */
export class AdiantamentoNovo extends Error {
  constructor() {
    super(
      "Há um adiantamento novo e nada foi pago. A lista foi atualizada: pague de novo para descontar.",
    );
  }
}

/** Paga a quem não tem adiantamento em aberto. O banco confere: adiantamento dado nesse meio-tempo recusa com `AdiantamentoNovo`. */
export async function pagarSemAdiantamento(
  loja: string,
  p: Omit<PagamentoComAdiantamento, "saldo"> & ({ ate: string } | { comissoes: string[] }),
): Promise<void> {
  const { error } = await pedirPagamento(loja, { ...p, saldo: 0 }, 0);
  if (error?.message === "adiantamento_mudou") throw new AdiantamentoNovo();
  if (error?.message === "comissoes_mudaram") throw new ComissoesMudaram();
  if (error) throw error;
}

/** A frase da recusa, ou nulo quando pagou. */
export async function pagarComissoesComAdiantamento(
  loja: string,
  p: PagamentoComAdiantamento,
  desconto: number,
): Promise<string | null> {
  const falhou =
    "Não foi possível confirmar o pagamento. Confira a lista antes de tentar de novo: nada é pago duas vezes.";
  try {
    const { error } = await pedirPagamento(loja, p, desconto);
    if (!error) return null;
    if (error.message === "adiantamento_mudou" || error.message === "comissoes_mudaram") {
      return "A conta mudou e nada foi pago agora. A lista foi atualizada: confira e tente de novo.";
    }
    return mensagemDeErroParaTela(error, falhou);
  } catch {
    return falhou;
  }
}
