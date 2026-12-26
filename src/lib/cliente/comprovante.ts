/**
 * Comprovante do pagamento do sinal, na conta do cliente (R62, migração 20261124003270).
 *
 * As leituras são funções do banco com posse pela conta (nunca a tabela de pagamentos, que só a
 * dona do estabelecimento lê); o comprovante não traz id do provedor. Aqui ficam os TEXTOS num lugar
 * só: o que depende da decisão da dona está marcado e se troca sem mexer na tela.
 */
import { supabase } from "@/integrations/supabase/client";
import { formatarCnpj } from "@/lib/comum/cnpj";
import { formatDateBR, formatTimeBR } from "@/lib/comum/format";
import { formatarReais } from "@/lib/financeiro/pagamento-agendamento";

/**
 * A frase do rodapé do comprovante (aprovada pela dona; reversível por ela). Quem trocar o texto troca
 * só esta constante.
 */
export const AVISO_DO_COMPROVANTE =
  "Este comprovante registra o pagamento feito pela internet. Não é nota fiscal.";

export type EstadoDoComprovante =
  | "pago"
  | "devolucao_em_andamento"
  | "estornado_em_parte"
  | "estornado"
  | "contestado";

/** Rodapé das listas do cliente: não diz se há pagamento, só onde pedir o que a conta não mostra. */
export const ONDE_PEDIR_O_COMPROVANTE = "Para o comprovante, peça ao estabelecimento.";

export const ROTULO_DO_ESTADO: Record<EstadoDoComprovante, string> = {
  pago: "Pago",
  devolucao_em_andamento: "Devolução em andamento",
  estornado_em_parte: "Estornado em parte",
  estornado: "Estornado",
  contestado: "Contestado",
};

const ROTULO_DO_METODO: Record<string, string> = { PIX: "Pix", CARD: "Cartão" };

export type Comprovante = {
  numero: string;
  pagoEm: string;
  valorCentavos: number;
  tipo: "sinal" | "pagamento";
  estornadoCentavos: number;
  /** devolução pedida e ainda não confirmada */
  emAndamentoCentavos: number;
  estado: EstadoDoComprovante;
  metodo: string;
  estabelecimento: string;
  /** razão social e CNPJ só quando cadastrados (CPF de MEI já sai do banco) */
  razaoSocial: string | null;
  cnpj: string | null;
  servico: string | null;
  horario: string;
  /** fuso do estabelecimento (as datas saem nele) */
  fuso: string;
};

export function rotuloDoMetodo(metodo: string): string {
  return ROTULO_DO_METODO[metodo] ?? metodo;
}

export function rotuloDoTipo(tipo: Comprovante["tipo"]): string {
  return tipo === "sinal" ? "Sinal" : "Pagamento";
}

/** Fuso que o navegador conhece (um nome fora do padrão derrubaria a formatação da data). */
function fusoValido(fuso: string): boolean {
  try {
    new Intl.DateTimeFormat("pt-BR", { timeZone: fuso });
    return true;
  } catch {
    return false;
  }
}

const ESTADOS = new Set<string>(Object.keys(ROTULO_DO_ESTADO));

const ehTexto = (v: unknown): v is string => typeof v === "string" && v !== "";
const ehInteiro = (v: unknown): v is number => typeof v === "number" && Number.isInteger(v);

/** Resposta da função do banco → comprovante, ou null quando a forma não é a combinada. */
export function lerComprovanteDoBanco(bruto: unknown): Comprovante | null {
  if (!bruto || typeof bruto !== "object") return null;
  const j = bruto as Record<string, unknown>;
  if (
    !ehTexto(j.numero) ||
    !ehTexto(j.pago_em) ||
    !ehInteiro(j.valor_centavos) ||
    !ehInteiro(j.estornado_centavos) ||
    !ehTexto(j.estado) ||
    !ESTADOS.has(j.estado) ||
    !ehTexto(j.metodo) ||
    // só reais: outra moeda nunca aparece com o símbolo errado (falha explícita)
    j.moeda !== "BRL" ||
    !ehTexto(j.estabelecimento) ||
    !ehTexto(j.horario) ||
    (j.tipo !== "sinal" && j.tipo !== "pagamento")
  ) {
    return null;
  }
  return {
    numero: j.numero,
    pagoEm: j.pago_em,
    valorCentavos: j.valor_centavos,
    tipo: j.tipo,
    estornadoCentavos: j.estornado_centavos,
    emAndamentoCentavos: ehInteiro(j.estorno_em_andamento_centavos)
      ? j.estorno_em_andamento_centavos
      : 0,
    estado: j.estado as EstadoDoComprovante,
    metodo: j.metodo,
    estabelecimento: j.estabelecimento,
    razaoSocial: ehTexto(j.razao_social) ? j.razao_social : null,
    cnpj: ehTexto(j.cnpj) ? j.cnpj : null,
    servico: ehTexto(j.servico) ? j.servico : null,
    horario: j.horario,
    fuso: ehTexto(j.fuso) && fusoValido(j.fuso) ? j.fuso : "America/Sao_Paulo",
  };
}

/**
 * Resposta das funções do comprovante → os comprovantes, ou null quando a forma não é a combinada (um item
 * estranho derruba a lista inteira: melhor "não foi possível" que um comprovante a menos).
 */
export function lerComprovantesDaResposta(bruto: unknown): Comprovante[] | null {
  if (!bruto || typeof bruto !== "object") return null;
  const lista = (bruto as Record<string, unknown>).comprovantes;
  if (!Array.isArray(lista) || lista.length === 0) return null;
  const itens = lista.map(lerComprovanteDoBanco);
  return itens.every((i): i is Comprovante => i !== null) ? itens : null;
}

export type LeituraDoComprovante = { ok: true; comprovantes: Comprovante[] | null } | { ok: false };

/** Os comprovantes de UM agendamento que a conta logada fez (null: não há, ou não foi ela). */
export async function lerComprovante(agendamentoId: string): Promise<LeituraDoComprovante> {
  try {
    const { data, error } = await supabase.rpc("brizu_comprovante_do_sinal", {
      _appointment_id: agendamentoId,
    });
    if (error) return { ok: false };
    if (data === null || data === undefined) return { ok: true, comprovantes: null };
    const comprovantes = lerComprovantesDaResposta(data);
    // forma inesperada: falha de leitura (tentar de novo), nunca "sem comprovante"
    return comprovantes ? { ok: true, comprovantes } : { ok: false };
  } catch {
    return { ok: false };
  }
}

/**
 * O comprovante pela equipe do estabelecimento. `null`: esta conta não pode ver; lista vazia: o atendimento
 * não tem pagamento pela internet.
 */
export async function lerComprovantePelaEquipe(
  agendamentoId: string,
): Promise<LeituraDoComprovante> {
  try {
    const { data, error } = await supabase.rpc("brizu_comprovante_pela_equipe", {
      _appointment_id: agendamentoId,
    });
    if (error) return { ok: false };
    if (data === null || data === undefined) return { ok: true, comprovantes: null };
    const lista = (data as Record<string, unknown>).comprovantes;
    if (Array.isArray(lista) && lista.length === 0) return { ok: true, comprovantes: [] };
    const comprovantes = lerComprovantesDaResposta(data);
    return comprovantes ? { ok: true, comprovantes } : { ok: false };
  } catch {
    return { ok: false };
  }
}

/** O comprovante em texto, para compartilhar (mensagem, e-mail). */
export function textoDoComprovante(comprovantes: Comprovante[]): string {
  const blocos = comprovantes.map((c) => {
    const quando = (v: string) => `${formatDateBR(v, c.fuso)} às ${formatTimeBR(v, c.fuso)}`;
    return [
      c.estabelecimento,
      c.razaoSocial ? `Razão social: ${c.razaoSocial}` : null,
      c.cnpj ? `CNPJ: ${formatarCnpj(c.cnpj)}` : null,
      `Comprovante ${c.numero}`,
      `Situação: ${ROTULO_DO_ESTADO[c.estado]}`,
      `${rotuloDoTipo(c.tipo)}: ${formatarReais(c.valorCentavos)}`,
      c.estornadoCentavos > 0 ? `Estornado: ${formatarReais(c.estornadoCentavos)}` : null,
      c.emAndamentoCentavos > 0
        ? `Devolução pedida: ${formatarReais(c.emAndamentoCentavos)}`
        : null,
      `Forma: ${rotuloDoMetodo(c.metodo)}`,
      `Pago em: ${quando(c.pagoEm)}`,
      c.servico ? `Serviço: ${c.servico}` : null,
      `Horário: ${quando(c.horario)}`,
    ]
      .filter(Boolean)
      .join("\n");
  });
  return [...blocos, AVISO_DO_COMPROVANTE].join("\n\n");
}

const POR_LEITURA = 100; // o banco olha no máximo 100 ids por vez

/**
 * Quais, entre estes agendamentos, têm comprovante. A lista é lida em blocos de 100. Falha de
 * qualquer bloco devolve null (quem chama pode tentar de novo); nunca "nenhum" no lugar de falha.
 */
export async function agendamentosComComprovante(ids: string[]): Promise<Set<string> | null> {
  const unicos = [...new Set(ids)];
  if (unicos.length === 0) return new Set();
  const blocos: string[][] = [];
  for (let i = 0; i < unicos.length; i += POR_LEITURA)
    blocos.push(unicos.slice(i, i + POR_LEITURA));
  try {
    const respostas = await Promise.all(
      blocos.map((bloco) => supabase.rpc("brizu_agendamentos_com_comprovante", { _ids: bloco })),
    );
    const com = new Set<string>();
    for (const { data, error } of respostas) {
      if (error || !Array.isArray(data)) return null;
      for (const id of data) if (typeof id === "string") com.add(id);
    }
    return com;
  } catch {
    return null;
  }
}
