/**
 * Clube de assinatura do cliente (3486): incluir, marcar "recebi", encerrar e ver o que resta. Quem pode o quê, os prazos e
 * a receita no livro são do banco; aqui ficam os tipos, as chamadas e as frases.
 */
import { supabase } from "@/integrations/supabase/client";
import { formatCents } from "@/lib/comum/format";
import { AVISO_CONTA_SO_LEITURA } from "@/lib/comum/mensagem-de-erro";
import {
  rotuloMetodoPagamento,
  type FormaDePagamentoDoPacote,
} from "@/lib/financeiro/metodo-pagamento";
import { rotuloDia } from "@/lib/shop-clock";
import type { TextoDoRamo } from "@/lib/loja/ramos";

export type SituacaoDoClube = "em_dia" | "nao_renova" | "atrasado" | "pausado" | "encerrado";
export type CicloDoClube = "monthly" | "quarterly" | "yearly";
export type BeneficioDoClube = { service_id: string; servico: string; quantidade: number };
export type SaldoDoClube = { servico: string; quantidade: number; usados: number };

export type PlanoDoClube = {
  id: string;
  nome: string;
  preco_centavos: number;
  ciclo: CicloDoClube;
  beneficios: BeneficioDoClube[];
};

type Clube = {
  id: string;
  plano: string;
  preco_centavos: number;
  ciclo: CicloDoClube;
  situacao: SituacaoDoClube;
  /** AAAA-MM-DD: o primeiro dia sem pagamento */
  pago_ate: string;
  /** AAAA-MM-DD: o primeiro dia sem o clube, quando alguém o encerrou */
  acaba_em: string | null;
  saldo: SaldoDoClube[];
};

export type Assinante = Clube & {
  cliente: string;
  recebe_agora: boolean;
  /** só para a dona e a sócia */
  devolvivel_centavos: number | null;
  /** como entrou o que ainda dá para devolver; só para a dona e a sócia */
  pagos: { forma: string; valor_centavos: number }[] | null;
};

export type MeuClube = Clube & { loja: string; loja_slug: string | null };

export type ClubesDoEstabelecimento = {
  /** falso com o plano do estabelecimento vencido ou sem clube */
  pode_receber: boolean;
  gestao: boolean;
  pode_devolver: boolean;
  /** só os ativos e com benefício */
  planos: PlanoDoClube[];
  assinantes: Assinante[];
};

export const CICLO: Record<CicloDoClube, string> = {
  monthly: "por mês",
  quarterly: "por trimestre",
  yearly: "por ano",
};

export const SITUACAO: Record<SituacaoDoClube, string> = {
  em_dia: "Em dia",
  nao_renova: "Não renova",
  atrasado: "Pagamento atrasado",
  pausado: "Pausado",
  encerrado: "Encerrado",
};

const dia = (iso: string) => rotuloDia(iso, { day: "2-digit", month: "2-digit", year: "numeric" });

/** O que a situação quer dizer, para quem atende e para o cliente. */
export function explicarSituacao(c: Pick<Clube, "situacao" | "pago_ate" | "acaba_em">): string {
  switch (c.situacao) {
    case "em_dia":
      return `Próximo pagamento em ${dia(c.pago_ate)}.`;
    case "nao_renova":
      return `Vale até a véspera de ${dia(c.acaba_em ?? c.pago_ate)} e não renova.`;
    case "atrasado":
      return `Venceu em ${dia(c.pago_ate)}. O benefício ainda vale até 7 dias depois do vencimento.`;
    case "pausado":
      return `Venceu em ${dia(c.pago_ate)}. O benefício está pausado e volta com o pagamento. Sem pagar, o clube acaba 30 dias depois do vencimento.`;
    default:
      return "O clube acabou.";
  }
}

/** "O cliente pagou em PIX." Com dois períodos pagos, diz quanto entrou em cada um. */
export function comoPagou(pagos: NonNullable<Assinante["pagos"]>, doRamo: TextoDoRamo): string {
  const [unico, outro] = pagos;
  if (!unico) return "";
  if (!outro) return doRamo`O cliente pagou em ${rotuloMetodoPagamento(unico.forma)}.`;
  const partes = pagos.map(
    (p) => `${formatCents(p.valor_centavos)} em ${rotuloMetodoPagamento(p.forma)}`,
  );
  return doRamo`O cliente pagou ${partes.join(" e ")}.`;
}

export const resta = (s: SaldoDoClube): number => Math.max(0, s.quantidade - s.usados);

export function textoDosBeneficios(b: Pick<BeneficioDoClube, "servico" | "quantidade">[]): string {
  return b.map((x) => `${x.quantidade} de ${x.servico}`).join(", ");
}

const RECUSA: Record<string, string> = {
  CLIENTE_NAO_ENCONTRADO: "Cliente não encontrado neste estabelecimento.",
  PLANO_INDISPONIVEL: "Este plano do clube não está mais ativo. Escolha outro.",
  PLANO_SEM_BENEFICIO: "Este plano ainda não tem benefício. Cadastre um em Planos.",
  JA_PARTICIPA: "Este cliente já participa deste clube. Se for renovação, use Recebi.",
  CAIXA_FECHADO: "Para receber ou devolver em dinheiro, abra o caixa antes.",
  SOMENTE_LEITURA: AVISO_CONTA_SO_LEITURA,
  JA_RECEBIDO: "Este período já foi recebido por outra pessoa. Atualize a lista.",
  CEDO_DEMAIS: "O próximo período só pode ser recebido a partir de 10 dias antes do vencimento.",
  NAO_RENOVA: "Este clube foi encerrado para o fim do período e não recebe outro.",
  ENCERRADO: "Este clube já foi encerrado. Atualize a lista.",
  PEDIDO_DE_OUTRA_VENDA:
    "A tentativa anterior já tinha entrado, com os dados de antes. Confira na lista antes de repetir.",
  ACIMA_DO_SALDO: "O valor passa do que foi pago neste período.",
  MOTIVO_INVALIDO: "Escreva o motivo, de 3 a 200 letras.",
  VALOR_INVALIDO: "Informe um valor maior que zero.",
  CHAVE_DE_OUTRO_PEDIDO:
    "A tentativa anterior já tinha entrado, com os dados de antes. Confira no financeiro antes de repetir.",
  FORMA_INVALIDA: "Escolha como o dinheiro volta.",
};

export type RespostaDoClube = { ok: true; repetido: boolean } | { ok: false; aviso: string };

function resposta(data: unknown): RespostaDoClube {
  const r = data as { ok: boolean; code?: string; repetido?: boolean };
  return r.ok
    ? { ok: true, repetido: r.repetido === true }
    : { ok: false, aviso: RECUSA[r.code ?? ""] ?? "Não deu para concluir agora. Tente de novo." };
}

export async function lerClubes(loja: string): Promise<ClubesDoEstabelecimento> {
  const { data, error } = await supabase.rpc("brizu_clubes_do_estabelecimento", { _shop_id: loja });
  if (error) throw error;
  return data as unknown as ClubesDoEstabelecimento;
}

/** O serviço que o clube já cobriu no atendimento da comanda; nulo quando não cobriu nenhum. */
export async function lerServicoDoClube(loja: string, comanda: string): Promise<string | null> {
  const { data, error } = await supabase.rpc("brizu_servico_do_clube_na_comanda", {
    _shop_id: loja,
    _comanda_id: comanda,
  });
  if (error) throw error;
  return data;
}

export async function lerMeusClubes(): Promise<MeuClube[]> {
  const { data, error } = await supabase.rpc("brizu_meus_clubes");
  if (error) throw error;
  return data as unknown as MeuClube[];
}

export async function incluirNoClube(p: {
  loja: string;
  cliente: string;
  plano: string;
  forma: FormaDePagamentoDoPacote;
  pedido: string;
}): Promise<RespostaDoClube> {
  const { data, error } = await supabase.rpc("brizu_incluir_no_clube", {
    _shop_id: p.loja,
    _client_id: p.cliente,
    _plan_id: p.plano,
    _forma: p.forma,
    _pedido_id: p.pedido,
  });
  if (error) throw error;
  return resposta(data);
}

export async function receberClube(p: {
  assinatura: string;
  forma: FormaDePagamentoDoPacote;
  pagoAte: string;
  pedido: string;
}): Promise<RespostaDoClube> {
  const { data, error } = await supabase.rpc("brizu_receber_clube", {
    _subscription_id: p.assinatura,
    _forma: p.forma,
    _pago_ate: p.pagoAte,
    _pedido_id: p.pedido,
  });
  if (error) throw error;
  return resposta(data);
}

export async function encerrarClube(p: {
  assinatura: string;
  agora: boolean;
  devolucao: { centavos: number; forma: FormaDePagamentoDoPacote; motivo: string } | null;
  pedido: string;
}): Promise<RespostaDoClube> {
  const { data, error } = await supabase.rpc("brizu_encerrar_clube", {
    _subscription_id: p.assinatura,
    _agora: p.agora,
    _devolver_cents: p.devolucao?.centavos ?? 0,
    _forma: p.devolucao?.forma ?? "",
    _motivo: p.devolucao?.motivo ?? "",
    _pedido_id: p.pedido,
  });
  if (error) throw error;
  return resposta(data);
}

export async function lerServicosDoClube(loja: string): Promise<{ id: string; name: string }[]> {
  const { data, error } = await supabase
    .from("services")
    .select("id, name")
    .eq("shop_id", loja)
    .eq("active", true)
    .order("name");
  if (error) throw error;
  return data;
}

/** O banco confere os serviços e põe o nome deles. Quem já participa continua com o que contratou. */
export async function gravarBeneficios(
  loja: string,
  plano: string,
  beneficios: Pick<BeneficioDoClube, "service_id" | "quantidade">[],
): Promise<void> {
  const { data, error } = await supabase
    .from("subscription_plans")
    .update({ benefits: beneficios })
    .eq("id", plano)
    .eq("shop_id", loja)
    .select("id");
  if (error) throw error;
  if (data.length === 0) throw new Error("sem_permissao");
}
