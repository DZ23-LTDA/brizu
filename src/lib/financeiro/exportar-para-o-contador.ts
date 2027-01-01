import { z } from "zod";

import { supabase } from "@/integrations/supabase/client";
import { gerarCsv, type CelulaCsv } from "@/lib/comum/csv";
import { dataPuraBR } from "@/lib/comum/format";
import { mensagemDeErroParaTela } from "@/lib/comum/mensagem-de-erro";
import { rotuloMetodoPagamento } from "@/lib/financeiro/metodo-pagamento";
import { dataValida, hojeNaLoja, inicioDoMes, somarDias } from "@/lib/shop-clock";

/**
 * O arquivo do contador. O banco (migração 20261124003598) confere quem pede, grava o registro e devolve linhas e totais
 * do mesmo instante. Os totais seguem a régua dos Relatórios; se a soma das linhas não fechar com eles, não há arquivo.
 * Nenhum nome, telefone ou e-mail de cliente vem do banco.
 */
const Lancamento = z.object({
  dia: z.string(),
  tipo: z.enum(["receita", "despesa", "devolucao", "contestacao"]),
  categoria: z.string().nullable(),
  descricao: z.string().nullable(),
  forma: z.string().nullable(),
  /** o valor RECEBIDO (líquido): é o único que soma nos totais */
  centavos: z.number().int(),
  /** o valor cheio da venda (= recebido + desconto); igual ao recebido quando não houve desconto (migração 20261124003628) */
  cheio: z.number().int(),
  /** o desconto da loja (promoção, cupom ou manual) embutido na venda; 0 fora das receitas */
  desconto: z.number().int(),
  atendimento: z.string().nullable(),
  comanda: z.string().nullable(),
});
const Comissao = z.object({
  dia: z.string(),
  profissional: z.string().nullable(),
  centavos: z.number().int(),
  paga: z.boolean(),
  paga_em: z.string().nullable(),
  atendimento: z.string().nullable(),
});
/**
 * A comissão paga virou despesa no livro (migração 20261124003555). O arquivo a tira das despesas comuns
 * e a traz aqui, pela DATA DO PAGAMENTO, com bruto, devolvido (serviço devolvido, 003559) e líquido — a DESPESA
 * reconhecida (= bruto − devolvido; não é o dinheiro entregue, que o adiantamento pode reduzir, mas a despesa que o
 * contador lança). Assim ela não some nem conta duas vezes, mesmo quando serviço e pagamento caem em meses diferentes.
 */
const ComissaoPaga = z.object({
  dia: z.string(),
  profissional: z.string().nullable(),
  bruto: z.number().int(),
  devolvido: z.number().int(),
  liquido: z.number().int(),
});

const soma = (linhas: readonly { centavos: number }[]) =>
  linhas.reduce((total, l) => total + l.centavos, 0);

const Resposta = z
  .object({
    lancamentos: z.array(Lancamento),
    comissoes: z.array(Comissao),
    comissoes_pagas: z.array(ComissaoPaga),
    totais: z.object({
      receitas_centavos: z.number().int(),
      /** com as devoluções dentro; EXCLUI os pagamentos de comissão (vão em comissoes_pagas_centavos) */
      despesas_centavos: z.number().int(),
      devolucoes_centavos: z.number().int(),
      comissoes_centavos: z.number().int(),
      /** soma da despesa reconhecida (bruto − devolvido) das comissões pagas no período */
      comissoes_pagas_centavos: z.number().int(),
      /** informativo: soma dos descontos dados nas receitas do período; não entra em nenhum outro total */
      descontos_dados_centavos: z.number().int(),
    }),
  })
  .refine(({ lancamentos, comissoes, comissoes_pagas, totais }) => {
    const de = (...tipos: string[]) => soma(lancamentos.filter((l) => tipos.includes(l.tipo)));
    const liquidoPago = comissoes_pagas.reduce((total, c) => total + c.liquido, 0);
    // cheio = recebido + desconto em TODA linha (desconto 0 fora das receitas); o desconto nunca é negativo
    const descontoCoerente = lancamentos.every(
      (l) => l.desconto >= 0 && l.cheio === l.centavos + l.desconto,
    );
    const descontosDados = lancamentos
      .filter((l) => l.tipo === "receita")
      .reduce((total, l) => total + l.desconto, 0);
    // sanidade de linha, sem travar o arquivo inteiro: a relação exata (líquido = bruto − devolvido) é do
    // servidor (003559 + passo 291 do pós-voo). Uma linha divergente — lançamento editado, devolução lançada
    // depois do pagamento, dado legado — não deve bloquear a exportação do período inteiro; aqui só conferimos
    // limites (não negativos, devolvido e líquido dentro do bruto).
    const pagasCoerentes = comissoes_pagas.every(
      (c) =>
        c.bruto >= 0 &&
        c.devolvido >= 0 &&
        c.liquido >= 0 &&
        c.devolvido <= c.bruto &&
        c.liquido <= c.bruto,
    );
    return (
      de("receita") === totais.receitas_centavos &&
      de("devolucao", "contestacao") === totais.devolucoes_centavos &&
      de("despesa", "devolucao", "contestacao") === totais.despesas_centavos &&
      soma(comissoes) === totais.comissoes_centavos &&
      liquidoPago === totais.comissoes_pagas_centavos &&
      descontosDados === totais.descontos_dados_centavos &&
      descontoCoerente &&
      pagasCoerentes
    );
  });

export type ArquivoDoContador = z.infer<typeof Resposta>;
export type Periodo = { de: string; ate: string };

const ERRO_AO_EXPORTAR = "Não foi possível gerar o arquivo. Nada foi baixado. Tente de novo.";
const ERROS_DO_BANCO: Record<string, string> = {
  LIMITE_DE_EXPORTACOES:
    "Você já gerou 5 arquivos na última hora. Espere um pouco para gerar outro.",
  PERIODO_LONGO: "Escolha um período de até um ano.",
  PERIODO_INVALIDO: "Confira as datas: o começo tem de vir antes do fim.",
};

/** O banco pede login dos últimos 15 minutos (migração 20261124003433). */
export class PrecisaEntrarDeNovo extends Error {}

/** O mês passado inteiro, no relógio do estabelecimento: é o que o contador costuma pedir. */
export function mesPassado(agora: Date, fuso: string): Periodo {
  const ate = somarDias(inicioDoMes(hojeNaLoja(agora, fuso)), -1);
  return { de: inicioDoMes(ate), ate };
}

export function esteMes(agora: Date, fuso: string): Periodo {
  const ate = hojeNaLoja(agora, fuso);
  return { de: inicioDoMes(ate), ate };
}

/** O que falta acertar no período, ou null se ele serve. O banco confere de novo. */
export function problemaNoPeriodo({ de, ate }: Periodo): string | null {
  if (!dataValida(de) || !dataValida(ate)) return "Preencha as duas datas.";
  if (de > ate) return ERROS_DO_BANCO.PERIODO_INVALIDO!;
  if (somarDias(de, 365) < ate) return ERROS_DO_BANCO.PERIODO_LONGO!;
  return null;
}

/** Tudo do período. Lança a mensagem que vai para a tela. */
export async function lerParaOContador(shopId: string, p: Periodo): Promise<ArquivoDoContador> {
  const { data, error } = await supabase.rpc("brizu_exportar_para_o_contador", {
    _shop_id: shopId,
    _de: p.de,
    _ate: p.ate,
  });
  if (error?.message.includes("LOGIN_RECENTE_NECESSARIO")) throw new PrecisaEntrarDeNovo();
  if (error) {
    const conhecido = Object.keys(ERROS_DO_BANCO).find((c) => error.message.includes(c));
    throw new Error(
      conhecido ? ERROS_DO_BANCO[conhecido] : mensagemDeErroParaTela(error, ERRO_AO_EXPORTAR),
    );
  }
  const lida = Resposta.safeParse(data);
  if (!lida.success) throw new Error(ERRO_AO_EXPORTAR);
  return lida.data;
}

const TIPOS: Record<ArquivoDoContador["lancamentos"][number]["tipo"], string> = {
  receita: "Receita",
  despesa: "Despesa",
  devolucao: "Devolução",
  contestacao: "Contestação perdida",
};

/** 123456 vira "1234,56": sem ponto de milhar, a planilha em português lê como número. */
const reais = (centavos: number) => (centavos / 100).toFixed(2).replace(".", ",");

function codigo(atendimento: string | null, comanda: string | null): string {
  if (comanda) return `Comanda ${comanda}`;
  return atendimento ? `Atendimento ${atendimento}` : "";
}

/**
 * Uma linha por lançamento. A comissão aparece em DUAS colunas que NÃO se somam entre si: "Comissão (R$)" é a
 * competência (pela data do serviço, valor bruto, com a situação paga/a pagar) e "Comissão paga (R$)" é a despesa
 * realizada (pela data do pagamento, o líquido de fato lançado = bruto − devolvido). Nenhuma das duas entra em
 * "Saída", que fica só com as despesas comuns — assim nenhuma coluna conta a mesma comissão duas vezes. O contador
 * escolhe uma visão: realizado = Saída + Comissão paga; competência = Saída + Comissão. As despesas comuns somadas às
 * comissões pagas fecham com o Financeiro, que desde a 003555 conta o pagamento como despesa.
 */
export function csvDoContador({
  lancamentos,
  comissoes,
  comissoes_pagas,
}: ArquivoDoContador): string {
  const linhas: { dia: string; celulas: CelulaCsv[] }[] = [
    ...lancamentos.map((l) => ({
      dia: l.dia,
      celulas: [
        dataPuraBR(l.dia),
        TIPOS[l.tipo],
        l.categoria ?? "Sem categoria",
        l.descricao,
        rotuloMetodoPagamento(l.forma),
        l.tipo === "receita" ? reais(l.centavos) : "",
        l.tipo === "receita" ? "" : reais(l.centavos),
        "",
        codigo(l.atendimento, l.comanda),
        "",
        "",
        "",
        l.tipo === "receita" ? reais(l.cheio) : "",
        l.tipo === "receita" && l.desconto > 0 ? reais(l.desconto) : "",
      ],
    })),
    ...comissoes.map((c) => ({
      dia: c.dia,
      celulas: [
        dataPuraBR(c.dia),
        "Comissão",
        "",
        "",
        "",
        "",
        "",
        reais(c.centavos),
        codigo(c.atendimento, null),
        c.profissional ?? "Profissional sem nome",
        c.paga ? (c.paga_em ? `Paga em ${dataPuraBR(c.paga_em)}` : "Paga") : "A pagar",
        "",
        "",
        "",
      ],
    })),
    ...comissoes_pagas.map((c) => ({
      dia: c.dia,
      celulas: [
        dataPuraBR(c.dia),
        "Comissão paga",
        "",
        c.devolvido > 0
          ? `Bruto ${reais(c.bruto)}; devolvido ${reais(c.devolvido)}`
          : `Bruto ${reais(c.bruto)}`,
        "",
        "",
        "",
        "",
        "",
        c.profissional ?? "Profissional sem nome",
        "Paga",
        reais(c.liquido),
        "",
        "",
      ],
    })),
  ];
  // a ordenação é estável: no mesmo dia, os lançamentos do livro vêm antes das comissões e estas antes das pagas
  linhas.sort((a, b) => (a.dia < b.dia ? -1 : a.dia > b.dia ? 1 : 0));
  return gerarCsv([
    [
      "Data",
      "Tipo",
      "Categoria",
      "Descrição",
      "Forma de pagamento",
      "Entrada (R$)",
      "Saída (R$)",
      "Comissão (R$)",
      "Atendimento ou comanda",
      "Profissional",
      "Situação da comissão",
      "Comissão paga (R$)",
      "Valor cheio (R$)",
      "Desconto (R$)",
    ],
    ...linhas.map((l) => l.celulas),
  ]);
}

export const nomeDoArquivoDoContador = ({ de, ate }: Periodo) => `contador-${de}-a-${ate}.csv`;

/** As 20 últimas exportações: quem, quando e qual período. */
export async function lerExportacoesDoContador(shopId: string) {
  const { data, error } = await supabase.rpc("brizu_exportacoes_para_o_contador", {
    _shop_id: shopId,
  });
  if (error) throw error;
  return data;
}

/**
 * Ajustes de períodos já enviados (item 1.294, migração 20261124003690). Depois que a dona baixa o arquivo de um
 * período, uma venda pode mudar de competência (estorno, correção, cancelamento, lançamento tardio) e deixar o período
 * DESATUALIZADO sem aviso. Esta leitura compara o retrato do último download de cada período com os lançamentos de
 * agora e aponta quais períodos mudaram, por qual lançamento e de quanto. Não pede login recente nem grava nada.
 */
const MOTIVOS_DE_AJUSTE = ["entrou", "saiu", "mudou_de_dia", "corrigido"] as const;
export type MotivoDeAjuste = (typeof MOTIVOS_DE_AJUSTE)[number];

export const ROTULO_DO_MOTIVO: Record<MotivoDeAjuste, string> = {
  entrou: "Entrou depois",
  saiu: "Saiu do período",
  mudou_de_dia: "Mudou de dia",
  corrigido: "Valor corrigido",
};

const AjusteDeLancamento = z.object({
  /** de onde vem o lançamento; string aberta para tolerar origens futuras (ex.: 'vale' do vale-presente) sem quebrar a tela */
  origem: z.string(),
  /** o código (8 chars) do atendimento ou da comanda, para a dona achar o lançamento; null no lançamento manual */
  codigo: z.string().nullable(),
  dia: z.string(),
  tipo: z.string(),
  forma: z.string().nullable(),
  /** a diferença que o ajuste representa, COM sinal: saiu (negativo), entrou/corrigido (a diferença) */
  centavos: z.number().int(),
  motivo: z.enum(MOTIVOS_DE_AJUSTE),
  /** quando mudou de dia, o dia novo; null nos demais motivos */
  dia_novo: z.string().nullable(),
});

const TotaisDoAjuste = z.object({
  receitas_centavos: z.number().int(),
  despesas_centavos: z.number().int(),
  comissoes_centavos: z.number().int(),
  comissoes_pagas_centavos: z.number().int(),
});

const PeriodoComAjustes = z.object({
  de: z.string(),
  ate: z.string(),
  /** quando o período foi baixado pela última vez (o download que virou o retrato comparado) */
  baixado_em: z.string(),
  /** false quando o download é anterior ao recurso (só há registro, sem retrato): "não dá para comparar" */
  comparavel: z.boolean(),
  ajustes: z.array(AjusteDeLancamento),
  totais_ajustes: TotaisDoAjuste.nullable(),
});
export type PeriodoComAjustes = z.infer<typeof PeriodoComAjustes>;
export type AjusteDeLancamento = z.infer<typeof AjusteDeLancamento>;

const Ajustes = z.object({ periodos: z.array(PeriodoComAjustes) });

const ERRO_AO_LER_AJUSTES = "Não foi possível ver os períodos que mudaram. Tente de novo.";

/** Os períodos já enviados que mudaram desde o último download, do mais recente para o mais antigo. */
export async function lerAjustesDoContador(shopId: string): Promise<PeriodoComAjustes[]> {
  const { data, error } = await supabase.rpc("brizu_ajustes_do_contador", { _shop_id: shopId });
  if (error) throw new Error(mensagemDeErroParaTela(error, ERRO_AO_LER_AJUSTES));
  const lida = Ajustes.safeParse(data);
  if (!lida.success) throw new Error(ERRO_AO_LER_AJUSTES);
  return lida.data.periodos;
}
