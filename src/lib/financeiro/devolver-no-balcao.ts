import { supabase } from "@/integrations/supabase/client";
import { mensagemDeErroParaTela } from "@/lib/comum/mensagem-de-erro";
import type { Formas, NaoCorrige } from "@/lib/financeiro/formas-de-pagamento";
import type { GorjetaDaComanda } from "@/lib/financeiro/gorjetas";
import { rotuloMetodoPagamento } from "@/lib/financeiro/metodo-pagamento";
import { formatarReais } from "@/lib/financeiro/pagamento-agendamento";
import { resumoDoErro } from "@/lib/infra/resumo-do-erro";

/**
 * Devolver ao cliente, pela comanda, o que ele pagou no balcão, e desfazer (migração 20261124003161). O banco decide
 * quem pode, o limite e o prazo; aqui a resposta dele vira frase.
 */

type NaoDesfaz = "CAIXA_FECHADO" | "OUTRO_DIA";

export type Devolucao = {
  id: string;
  centavos: number;
  forma: string;
  /** nulo quando a ficha do cliente foi anonimizada */
  motivo: string | null;
  feitaEm: string;
  feitaPor: string | null;
  desfeitaEm: string | null;
  desfeitaPor: string | null;
  /** por que não é mais possível desfazer; nulo = ainda é */
  naoDesfaz: NaoDesfaz | null;
};

/** Uma troca só da forma, com o que era antes. Vem só para quem devolve. */
export type CorrecaoDeForma = {
  antes: Formas;
  depois: Formas;
  feitaEm: string;
  feitaPor: string | null;
};

/** PIX é sigla e continua em maiúsculas. */
const NO_MEIO_DA_FRASE: Record<string, string> = {
  cash: "dinheiro",
  credit: "crédito",
  debit: "débito",
  other: "outra forma",
};

export const TEXTOS_DA_DEVOLUCAO = {
  valor: (saldo: number) => `Informe um valor de até ${formatarReais(saldo)}.`,
  forma: "Escolha como o dinheiro volta.",
  motivo: "Escreva o motivo, com pelo menos 3 letras.",
  dinheiro: "O dinheiro sai da gaveta: o caixa precisa estar aberto.",
  outras: "Não mexe na gaveta. Faça o Pix ou o estorno da maquininha antes de registrar aqui.",
  online: (centavos: number) =>
    `${formatarReais(centavos)} foram pagos online: essa parte se devolve pela Agenda, em “Estornar”.`,
  contestado:
    "O cliente contestou este pagamento no cartão, e o banco vai decidir. Não devolva essa parte em dinheiro, para o cliente não receber duas vezes.",
  contestadoAoConfirmar:
    "Este atendimento tem um pagamento online em contestação no cartão. Se você devolver em dinheiro e o banco der razão ao cliente, o valor sai duas vezes.",
  conferindoContestacao: "Conferindo se há contestação no cartão...",
  contestacaoNaoConferida:
    "Não conseguimos conferir se há contestação no cartão. Toque em Tentar de novo antes de devolver em dinheiro.",
  perdida:
    "O cliente contestou este pagamento, e o banco já devolveu o valor a ele. Não devolva essa parte de novo.",
  desfazer: (centavos: number, forma: string) =>
    forma === "cash"
      ? `A devolução de ${formatarReais(centavos)} sai do Financeiro, e o valor volta a contar na gaveta. Desfaça só se o dinheiro não saiu ou já voltou.`
      : `A devolução de ${formatarReais(centavos)} sai do Financeiro. Desfaça só se o dinheiro não saiu ou já voltou.`,
  naoDesfaz: {
    CAIXA_FECHADO: "O caixa desta devolução já fechou: não é mais possível desfazer.",
    OUTRO_DIA: "Só é possível desfazer no mesmo dia da devolução.",
  } satisfies Record<NaoDesfaz, string>,
  formaDiferente: (forma: string, resta: number, centavos: number, desta: string) =>
    `Em ${NO_MEIO_DA_FRASE[forma] ?? rotuloMetodoPagamento(forma)}, ${resta > 0 ? `só restam ${formatarReais(resta)} ${desta}` : `não resta nada ${desta}`}. Os ${formatarReais(centavos)} saem por uma forma diferente da que o cliente usou. Confira antes de confirmar.`,
  semResposta: "Não foi possível confirmar. Tente de novo: a devolução não sai duas vezes.",
};

const RECUSAS: Record<string, string> = {
  VALOR_INVALIDO: "Informe um valor maior que zero.",
  FORMA_INVALIDA: TEXTOS_DA_DEVOLUCAO.forma,
  MOTIVO_INVALIDO: "Escreva o motivo, de 3 a 200 letras.",
  CAIXA_FECHADO: "O caixa está fechado. Abra o caixa ou escolha outra forma.",
  COMANDA_NAO_FECHADA: "Esta comanda não está mais fechada. Atualize a tela.",
  SEM_RECEITA: "Esta comanda não tem valor a devolver.",
  CHAVE_DE_OUTRO_PEDIDO:
    "O pedido anterior já tinha sido registrado. Confira a lista antes de devolver de novo.",
  JA_DESFEITA: "Esta devolução já foi desfeita.",
};
const SEM_PERMISSAO =
  "Você não tem permissão para fazer devoluções aqui. Peça a quem é responsável.";

type Resposta = { ok: true } | { ok: false; mensagem: string };
type RespostaDoBanco = {
  ok?: boolean;
  code?: string;
  saldo_cents?: number;
  resta_cents?: number;
} | null;

function recusaDoErro(acao: string, erro: { code?: string; message: string }): string | null {
  if (/shop_is_read_only/.test(erro.message)) return mensagemDeErroParaTela(erro);
  if (erro.code === "42501") return SEM_PERMISSAO;
  console.error(`[comandas] ${acao} falhou`, { motivo: resumoDoErro(erro) });
  return null;
}

export type DevolucaoDoBanco = {
  id: string;
  valor_cents: number;
  forma: string;
  motivo: string | null;
  feita_em: string;
  feita_por: string | null;
  desfeita_em: string | null;
  desfeita_por: string | null;
  nao_desfaz: NaoDesfaz | "JA_DESFEITA" | null;
};

export const lerDevolucao = (d: DevolucaoDoBanco): Devolucao => ({
  id: d.id,
  centavos: d.valor_cents,
  forma: d.forma,
  motivo: d.motivo,
  feitaEm: d.feita_em,
  feitaPor: d.feita_por,
  desfeitaEm: d.desfeita_em,
  desfeitaPor: d.desfeita_por,
  naoDesfaz: d.nao_desfaz === "JA_DESFEITA" ? null : d.nao_desfaz,
});

export async function lerDevolucoes(comandaId: string) {
  const { data, error } = await supabase.rpc("brizu_devolucoes_da_comanda", {
    _comanda_id: comandaId,
  });
  if (error) throw error;
  const r = data as {
    pode_devolver: boolean;
    saldo_cents: number | null;
    devolucoes: DevolucaoDoBanco[];
    formas: { forma: string; valor_cents: number }[];
    gorjetas?: {
      id: string;
      nome: string;
      valor_cents: number;
      forma: string;
      devolvida_em: string | null;
      entregue: boolean | null;
    }[];
    nao_corrige: NaoCorrige | null;
    /** as duas: ausentes = banco sem a 20261124003560 */
    coberta_por?: "clube" | "pacote" | null;
    fora_do_caixa?: boolean;
    correcoes:
      | { antes: Formas; depois: Formas; feita_em: string; feita_por: string | null }[]
      | null;
  };
  return {
    podeDevolver: r.pode_devolver,
    saldo: r.saldo_cents ?? 0,
    formas: r.formas.map((f) => ({ forma: f.forma, centavos: f.valor_cents })),
    gorjetas: (r.gorjetas ?? []).map(
      (g): GorjetaDaComanda => ({
        id: g.id,
        nome: g.nome,
        centavos: g.valor_cents,
        forma: g.forma,
        devolvida: g.devolvida_em !== null,
        entregue: g.entregue,
      }),
    ),
    naoCorrige: r.nao_corrige,
    cobertaPor: r.coberta_por ?? null,
    foraDoCaixa: r.fora_do_caixa ?? false,
    correcoes: (r.correcoes ?? []).map(
      (c): CorrecaoDeForma => ({
        antes: c.antes,
        depois: c.depois,
        feitaEm: c.feita_em,
        feitaPor: c.feita_por,
      }),
    ),
    devolucoes: r.devolucoes.map(lerDevolucao),
  };
}

/** `respondeu` falso: não se sabe se saiu; repita com a mesma chave. */
export type RespostaDaDevolucao = Resposta & { respondeu: boolean; pedeCiencia?: boolean };

/** O que o banco respondeu a um pedido de devolução, em frase. A mesma leitura para a comanda e para o pacote. */
export function lerRespostaDaDevolucao(
  { data, error }: { data: unknown; error: { code?: string; message: string } | null },
  pedido: { centavos: number; forma: string },
  venda: { desta: string; nesta: string; recusas?: Record<string, string> },
): RespostaDaDevolucao {
  if (error) {
    const recusa = recusaDoErro("devolver", error);
    return {
      ok: false,
      respondeu: recusa !== null,
      mensagem: recusa ?? TEXTOS_DA_DEVOLUCAO.semResposta,
    };
  }
  const r = data as RespostaDoBanco;
  if (r?.ok) return { ok: true, respondeu: true };
  if (r?.code === "ACIMA_DO_SALDO") {
    const saldo = r.saldo_cents ?? 0;
    return {
      ok: false,
      respondeu: true,
      mensagem:
        saldo > 0
          ? `O valor a devolver mudou: agora é possível devolver até ${formatarReais(saldo)}.`
          : `Tudo o que foi pago no balcão ${venda.nesta} já foi devolvido.`,
    };
  }
  if (r?.code === "FORMA_DIFERENTE") {
    return {
      ok: false,
      respondeu: true,
      pedeCiencia: true,
      mensagem: TEXTOS_DA_DEVOLUCAO.formaDiferente(
        pedido.forma,
        r.resta_cents ?? 0,
        pedido.centavos,
        venda.desta,
      ),
    };
  }
  const mensagem = venda.recusas?.[r?.code ?? ""] ?? RECUSAS[r?.code ?? ""];
  return {
    ok: false,
    respondeu: mensagem !== undefined,
    mensagem: mensagem ?? TEXTOS_DA_DEVOLUCAO.semResposta,
  };
}

export async function devolverNoBalcao(pedido: {
  comandaId: string;
  centavos: number;
  forma: string;
  motivo: string;
  chave: string;
  /** a pessoa já viu que o dinheiro sai por uma forma em que não entrou tanto */
  ciente?: boolean;
}): Promise<RespostaDaDevolucao> {
  const resposta = await supabase.rpc("brizu_devolver_no_balcao", {
    _comanda_id: pedido.comandaId,
    _valor_cents: pedido.centavos,
    _forma: pedido.forma,
    _motivo: pedido.motivo,
    _chave: pedido.chave,
    ...(pedido.ciente ? { _ciente: true } : {}),
  });
  return lerRespostaDaDevolucao(resposta, pedido, {
    desta: "desta comanda",
    nesta: "nesta comanda",
  });
}

export async function desfazerDevolucao(id: string): Promise<Resposta> {
  const { data, error } = await supabase.rpc("brizu_desfazer_devolucao", { _devolucao_id: id });
  if (error) {
    return {
      ok: false,
      mensagem:
        recusaDoErro("desfazer a devolução", error) ??
        "Não foi possível desfazer agora. Tente de novo.",
    };
  }
  const r = data as RespostaDoBanco;
  if (r?.ok) return { ok: true };
  const code = r?.code ?? "";
  return {
    ok: false,
    mensagem:
      code === "CAIXA_FECHADO" || code === "OUTRO_DIA"
        ? TEXTOS_DA_DEVOLUCAO.naoDesfaz[code]
        : (RECUSAS[code] ?? "Não foi possível desfazer agora. Tente de novo."),
  };
}
