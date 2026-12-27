/**
 * Atendimento pago por pacote (20261124003430): não há dinheiro neste atendimento, então o papel não se chama
 * recibo. O número da sessão é o que o banco gravou quando o atendimento foi concluído.
 */
import { formatarCnpj } from "@/lib/comum/cnpj";
import { formatDateBR, formatTimeBR } from "@/lib/comum/format";
import { NAO_E_NOTA_FISCAL } from "@/lib/comum/nota-fiscal";

export type SessaoDePacote = { servico: string; pacote: string };

export type ComprovanteDeSessao = SessaoDePacote & {
  sessao: number;
  total: number;
  estabelecimento: string;
  razao_social: string | null;
  cnpj: string | null;
  fuso: string;
  inicio: string;
  profissional: string | null;
  /** há algo cobrado à parte no atendimento: os valores ficam no recibo, não neste papel */
  outros_itens: boolean;
};

/** A linha do serviço no recibo: vale zero e não entra em nenhuma soma. */
export function itemDoPacote(s: SessaoDePacote) {
  return {
    nome: `${s.servico}, pago pelo pacote ${s.pacote}`,
    quantidade: 1,
    totalCentavos: 0,
  };
}

export function numeroDaSessao(s: ComprovanteDeSessao): string {
  return `Sessão ${s.sessao} de ${s.total}`;
}

export function fraseDaSessao(s: ComprovanteDeSessao): string {
  const resto = s.outros_itens
    ? "Os outros itens deste atendimento estão no recibo do estabelecimento."
    : "Sem valor a pagar neste atendimento.";
  return `${numeroDaSessao(s)} do pacote ${s.pacote}. ${resto}`;
}

export function diaDoAtendimento(c: ComprovanteDeSessao): string {
  return `${formatDateBR(c.inicio, c.fuso)} às ${formatTimeBR(c.inicio, c.fuso)}`;
}

export function textoDoComprovanteDeSessao(c: ComprovanteDeSessao, emissao: string): string {
  return [
    c.estabelecimento,
    c.razao_social ? `Razão social: ${c.razao_social}` : null,
    c.cnpj ? `CNPJ: ${formatarCnpj(c.cnpj)}` : null,
    "Comprovante de sessão de pacote",
    `${c.servico} em ${diaDoAtendimento(c)}`,
    c.profissional ? `Atendimento com ${c.profissional}` : null,
    "",
    fraseDaSessao(c),
    "",
    `${emissao}. ${NAO_E_NOTA_FISCAL}`,
  ]
    .filter((l) => l !== null)
    .join("\n");
}
