/**
 * Metas do mês por profissional (3441): valor atendido e atendimentos concluídos. Só acompanhamento, sem prêmio.
 * O realizado vem somado do banco, com o preço final dos atendimentos concluídos no mês do estabelecimento, como em
 * Relatórios. A sessão de pacote tem preço zero no atendimento e vem à parte, com o valor que a comissão usa.
 */
import { supabase } from "@/integrations/supabase/client";
import { formatCents } from "@/lib/comum/format";
import { AVISO_FORMATO_REAIS, centavosDoCampo } from "@/lib/financeiro/dinheiro";
import { rotuloDia } from "@/lib/shop-clock";

/** Meta vazia (null) é meta não definida, nunca zero. */
export type ValoresDaMeta = { valor_centavos: number | null; atendimentos: number | null };

export type MetaDoMes = ValoresDaMeta & {
  /** a última mudança depois de definida; `dia` é AAAA-MM-DD no relógio do estabelecimento */
  alterada: { dia: string; antes: ValoresDaMeta } | null;
};

export type Realizado = {
  /** preço dos atendimentos concluídos, o mesmo número do ranking de Relatórios */
  atendimentos_centavos: number;
  sessoes_centavos: number;
  /** concluídos no mês, com as sessões de pacote */
  atendimentos: number;
};

export type LinhaDaEquipe = {
  id: string;
  nome: string;
  ativo: boolean;
  meta: MetaDoMes | null;
  realizado: Realizado;
  /** devolvido ao cliente no mês: não sai da meta, mas a dona precisa saber */
  devolvido_centavos: number;
  /** dias fora da agenda no mês (AAAA-MM-DD), sem o motivo */
  ausencias: { de: string; ate: string }[];
};

export type MetasDaEquipe = {
  /** primeiro dia do mês (AAAA-MM-DD) */
  mes: string;
  /** por que não dá para mudar as metas deste mês; null = dá */
  bloqueio: "mes_encerrado" | "plano" | null;
  /** quantos ativos tinham meta no mês anterior e ainda não receberam decisão neste */
  repetiveis: number;
  profissionais: LinhaDaEquipe[];
};

/** Só existe quando a pessoa tem meta no mês. */
export type MinhaMeta = { mes: string; meta: MetaDoMes; realizado: Realizado };

export type Andamento = {
  feito: string;
  meta: string;
  /** 0 a 100, sempre para baixo: 99,9% não aparece como meta alcançada */
  percentual: number;
  /** "faltam R$ 500,00", ou null quando a meta foi alcançada */
  falta: string | null;
};

/** `um` é uma unidade: um atendimento, ou os 100 centavos de um real. */
function andamento(
  feito: number,
  meta: number,
  um: number,
  texto: (n: number) => string,
): Andamento {
  return {
    feito: texto(feito),
    meta: texto(meta),
    percentual: Math.min(100, Math.floor((feito * 100) / meta)),
    falta:
      feito >= meta ? null : `${meta - feito === um ? "falta" : "faltam"} ${texto(meta - feito)}`,
  };
}

export const valorRealizado = (r: Realizado): number =>
  r.atendimentos_centavos + r.sessoes_centavos;

export const textoDeAtendimentos = (n: number): string =>
  `${n.toLocaleString("pt-BR")} ${n === 1 ? "atendimento" : "atendimentos"}`;

export function andamentoDoValor(meta: ValoresDaMeta, r: Realizado): Andamento | null {
  return meta.valor_centavos === null
    ? null
    : andamento(valorRealizado(r), meta.valor_centavos, 100, formatCents);
}

export function andamentoDosAtendimentos(meta: ValoresDaMeta, r: Realizado): Andamento | null {
  return meta.atendimentos === null
    ? null
    : andamento(r.atendimentos, meta.atendimentos, 1, textoDeAtendimentos);
}

export const diaEMes = (dia: string): string =>
  rotuloDia(dia, { day: "2-digit", month: "2-digit" });

/** "R$ 5.000,00 e 80 atendimentos"; sem nenhuma das duas, "sem meta". */
export function textoDaMeta(meta: ValoresDaMeta): string {
  const partes = [
    meta.valor_centavos === null ? null : formatCents(meta.valor_centavos),
    meta.atendimentos === null ? null : textoDeAtendimentos(meta.atendimentos),
  ].filter(Boolean);
  return partes.join(" e ") || "sem meta";
}

/** Só a dona e a sócia. `mes` é o primeiro dia (AAAA-MM-DD), até o mês seguinte ao atual. */
export async function lerMetasDaEquipe(loja: string, mes: string): Promise<MetasDaEquipe> {
  const { data, error } = await supabase.rpc("brizu_metas_da_equipe", {
    _shop_id: loja,
    _mes: mes,
  });
  if (error) throw error;
  return data as unknown as MetasDaEquipe;
}

/** A de quem está logado, no mês atual; null sem meta. */
export async function lerMinhaMeta(loja: string): Promise<MinhaMeta | null> {
  const { data, error } = await supabase.rpc("brizu_minha_meta", { _shop_id: loja });
  if (error) throw error;
  return data as unknown as MinhaMeta | null;
}

/** As duas vazias tiram a meta. */
export async function definirMeta(
  loja: string,
  profissional: string,
  mes: string,
  meta: ValoresDaMeta,
): Promise<void> {
  const { error } = await supabase.rpc("brizu_definir_meta", {
    _shop_id: loja,
    _professional_id: profissional,
    _mes: mes,
    _valor_centavos: meta.valor_centavos ?? undefined,
    _atendimentos: meta.atendimentos ?? undefined,
  });
  if (error) throw error;
}

/** Copia as do mês anterior, sem trocar o que já foi decidido neste; devolve quantas. */
export async function repetirMetas(loja: string, mes: string): Promise<number> {
  const { data, error } = await supabase.rpc("brizu_repetir_metas", { _shop_id: loja, _mes: mes });
  if (error) throw error;
  return data;
}

const MAX_ATENDIMENTOS = 9999;

export type ErrosDaMeta = { valor?: string; atendimentos?: string };

/** Os dois campos como foram digitados. Vazio tira aquela meta; zero é recusado, porque já nasceria alcançada. */
export function lerCamposDaMeta(
  valor: string,
  atendimentos: string,
): { meta: ValoresDaMeta } | { erros: ErrosDaMeta } {
  const erros: ErrosDaMeta = {};
  const centavos = centavosDoCampo(valor);
  if (Number.isNaN(centavos)) erros.valor = AVISO_FORMATO_REAIS;
  else if (centavos === 0) erros.valor = "Para não ter meta de valor, deixe o campo vazio.";

  const digitado = atendimentos.trim();
  const quantidade = digitado === "" ? null : /^\d{1,4}$/.test(digitado) ? Number(digitado) : NaN;
  if (Number.isNaN(quantidade))
    erros.atendimentos = `Use um número inteiro, até ${MAX_ATENDIMENTOS}.`;
  else if (quantidade === 0)
    erros.atendimentos = "Para não ter meta de atendimentos, deixe o campo vazio.";

  return erros.valor || erros.atendimentos
    ? { erros }
    : { meta: { valor_centavos: centavos, atendimentos: quantidade } };
}
