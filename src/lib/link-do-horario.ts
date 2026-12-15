/**
 * O que a página do link mostra e pede (F27-2 B1). As regras ficam no banco;
 * aqui, só os textos e a chamada à rota pública.
 */

export type MotivoParaNaoCancelar = "janela" | "pago_online" | "iniciado" | "loja_indisponivel";

export type HorarioDoLink = {
  loja: string;
  slug: string;
  telefone: string | null;
  endereco: string | null;
  bairro: string | null;
  cidade: string | null;
  uf: string | null;
  fuso: string;
  servico: string | null;
  profissional: string | null;
  inicio: string;
  fim: string;
  confirmado: boolean;
  pode_confirmar: boolean;
  nao_cancela: MotivoParaNaoCancelar | null;
};

export const PORQUE_NAO_CANCELA: Record<MotivoParaNaoCancelar, string> = {
  janela:
    "Falta pouco para o horário, e a empresa cobra taxa para cancelar agora. Fale com ela antes de decidir.",
  pago_online:
    "Este horário foi pago pela internet. O cancelamento e a devolução são tratados pela empresa.",
  iniciado: "O horário já começou. Fale com a empresa.",
  loja_indisponivel: "Para cancelar este horário, fale com a empresa.",
};

/** O token vem depois do "#"; nada além dele. */
export function tokenDoEndereco(hash: string): string | null {
  const token = new URLSearchParams(hash.replace(/^#/, "")).get("t");
  return token && /^[A-Za-z0-9_-]{20,100}$/.test(token) ? token : null;
}

export type Acao = "ver" | "confirmar" | "cancelar";

export type RespostaDoLink =
  | { situacao: "ok"; horario: HorarioDoLink }
  | { situacao: "cancelado" }
  | { situacao: "invalido" }
  | { situacao: "recusado"; motivo: MotivoParaNaoCancelar }
  | { situacao: "espere" };

const SITUACOES = ["ok", "cancelado", "invalido", "recusado", "espere"];

export async function chamarLink(acao: Acao, token: string): Promise<RespostaDoLink> {
  const resposta = await fetch("/api/public/horario", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ acao, token }),
  });
  if (resposta.status === 429) return { situacao: "espere" };
  if (resposta.status >= 500) throw new Error("falha no servidor");
  const corpo = (await resposta.json()) as RespostaDoLink;
  // resposta de intermediário (proxy, firewall) não vira tela quebrada
  if (!SITUACOES.includes(corpo?.situacao)) throw new Error("resposta inesperada");
  return corpo;
}
