/**
 * O conteúdo do comprovante (R62): tipos, leitura da resposta do banco e o texto. Sem cliente do banco:
 * serve a tela e o servidor (e-mail).
 */
import { formatarCnpj } from "@/lib/comum/cnpj";
import { fusoValido } from "@/lib/comum/datetime";
import { formatDateBR, formatTimeBR } from "@/lib/comum/format";
import { NAO_E_NOTA_FISCAL } from "@/lib/comum/nota-fiscal";
import { formatarReais } from "@/lib/financeiro/pagamento-agendamento";

/**
 * A frase do rodapé do comprovante (aprovada pela dona; reversível por ela). Quem trocar o texto troca
 * só esta constante.
 */
export const AVISO_DO_COMPROVANTE = `Este comprovante registra o pagamento feito pela internet. ${NAO_E_NOTA_FISCAL}`;

export type EstadoDoComprovante =
  | "pago"
  | "devolucao_em_andamento"
  | "estornado_em_parte"
  | "estornado"
  | "contestado";

/** Rodapé das listas do cliente: onde baixar e onde pedir o que a conta não mostra; não diz se há pagamento. */
export const ONDE_PEDIR_O_COMPROVANTE =
  'O botão "Comprovante do pagamento" aparece no agendamento que tem comprovante nesta conta. Sem o botão, peça o comprovante ao estabelecimento.';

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
    fuso: fusoValido(ehTexto(j.fuso) ? j.fuso : null),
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
