/**
 * B11.4 — pagamento online do agendamento, no navegador.
 *
 * O token de posse (emitido pela rota de agendamento) fica SÓ na sessão deste
 * navegador (sessionStorage), nunca na URL: a volta da Stripe traz apenas o id do
 * pagamento (?p=), e a tela acha o token por ele. Fechar o navegador perde o
 * token: o pagamento segue possível pelo link que a loja mandar.
 */

export type MotivoIndisponivel =
  | "agendamento_inexistente"
  | "agendamento_encerrado"
  | "subconta_inativa"
  | "sem_meio"
  | "taxa_invalida"
  | "stripe_producao_bloqueada"
  | "tentar_de_novo";

export type RespostaDoPagamento =
  | { tipo: "sem_cobranca" }
  | { tipo: "ja_pago"; situacao: "pago" | "aguardando" | "contestado" }
  | { tipo: "checkout"; url: string; pagamentoId: string; valorCentavos: number }
  | { tipo: "indisponivel"; motivo: MotivoIndisponivel };

export type SituacaoDoPagamento =
  | "pago"
  | "aguardando"
  | "contestado"
  | "estornado"
  | "pendente"
  | "sem_cobranca";

export type PrevisaoDaCobranca = {
  cobraOnline: boolean;
  valorCentavos: number;
  meios: Array<"card" | "pix">;
};

const PREFIXO = "brizu:pagamento:";
const ULTIMO = `${PREFIXO}ultimo`;

function armazenamento(): Storage | null {
  try {
    return typeof window === "undefined" ? null : window.sessionStorage;
  } catch {
    return null;
  }
}

/** Guarda o token do agendamento, pelo id do pagamento (ou como o último). */
export function guardarToken(token: string, pagamentoId?: string): void {
  const s = armazenamento();
  if (!s) return;
  try {
    s.setItem(ULTIMO, token);
    if (pagamentoId) s.setItem(PREFIXO + pagamentoId, token);
  } catch {
    // sessão cheia ou bloqueada: a tela pede para recomeçar pelo link da loja
  }
}

/**
 * Com o id do pagamento (volta da Stripe), SÓ o token daquele pagamento: cair no
 * último guardado mostraria (ou cobraria) outro agendamento aberto nesta aba.
 */
export function lerToken(pagamentoId?: string | null): string | null {
  const s = armazenamento();
  if (!s) return null;
  try {
    return pagamentoId ? s.getItem(PREFIXO + pagamentoId) : s.getItem(ULTIMO);
  } catch {
    return null;
  }
}

/** Só segue para a página de pagamento da própria Stripe. */
export function urlDoCheckoutValida(url: string): boolean {
  try {
    const u = new URL(url);
    return u.protocol === "https:" && u.hostname === "checkout.stripe.com";
  } catch {
    return false;
  }
}

async function pedir<T>(corpo: { token: string; acao: "pagar" | "consultar" }): Promise<T> {
  const resp = await fetch("/api/public/agendamento-pagamento", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(corpo),
  });
  const json = (await resp.json().catch(() => null)) as {
    ok?: boolean;
    code?: string;
    data?: T;
  } | null;
  if (!resp.ok || !json?.ok || json.data === undefined) {
    throw new Error(resp.status === 429 ? "LIMITE" : (json?.code ?? `HTTP_${resp.status}`));
  }
  return json.data;
}

export function pedirPagamento(token: string): Promise<RespostaDoPagamento> {
  return pedir<RespostaDoPagamento>({ token, acao: "pagar" });
}

export async function consultarPagamento(token: string): Promise<SituacaoDoPagamento> {
  return (await pedir<{ situacao: SituacaoDoPagamento }>({ token, acao: "consultar" })).situacao;
}

/** null = não deu para saber (falha): a tela não promete pagamento no local. */
export async function previsaoDaCobranca(
  lojaId: string,
  servicoId: string,
): Promise<PrevisaoDaCobranca | null> {
  try {
    const q = new URLSearchParams({ loja: lojaId, servico: servicoId });
    // prazo: rede pendurada não pode deixar o botão de agendar travado
    const resp = await fetch(`/api/public/agendamento-pagamento?${q.toString()}`, {
      signal: AbortSignal.timeout(8000),
    });
    const json = (await resp.json().catch(() => null)) as {
      ok?: boolean;
      data?: PrevisaoDaCobranca;
    } | null;
    return resp.ok && json?.ok && json.data ? json.data : null;
  } catch {
    return null;
  }
}

export function mensagemDoMotivo(motivo: MotivoIndisponivel): string {
  switch (motivo) {
    case "stripe_producao_bloqueada":
      return "O pagamento online está desativado neste ambiente de testes. Nenhuma cobrança foi feita.";
    case "subconta_inativa":
    case "sem_meio":
    case "taxa_invalida":
      return "Esta loja não está recebendo pagamentos online agora. Fale com a loja para combinar o pagamento.";
    case "agendamento_encerrado":
      return "Este agendamento foi encerrado e não pode mais ser pago online.";
    case "agendamento_inexistente":
      return "Não encontramos este agendamento.";
    default:
      return "Não foi possível abrir o pagamento agora. Tente de novo em instantes.";
  }
}

export function formatarReais(centavos: number): string {
  return (centavos / 100).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
}

/** Linha de customer_payments vista pelo painel da loja. */
export type LinhaDePagamento = {
  status: string;
  amount_cents: number;
  method: string;
  created_at: string;
};

/**
 * Ordem de importância: dinheiro recebido (pago, estornado em parte ou contestado,
 * vale o mais recente) > estornado > em andamento > o resto (mais recente).
 * A MESMA regra no servidor (situação para o cliente) e no painel da loja.
 */
const PESO: Record<string, number> = {
  PAID: 0,
  PARTIALLY_REFUNDED: 0,
  CHARGEBACK: 0,
  REFUNDED: 1,
  PROCESSING: 2,
  PENDING: 3,
};

export function escolherPagamento<T extends LinhaDePagamento>(linhas: T[]): T | null {
  if (linhas.length === 0) return null;
  return [...linhas].sort(
    (a, b) =>
      (PESO[a.status] ?? 9) - (PESO[b.status] ?? 9) ||
      Date.parse(b.created_at) - Date.parse(a.created_at),
  )[0];
}

/** Saldo que ainda pode ser devolvido (0 quando nada a estornar). */
export function saldoEstornavel(linha: {
  status: string;
  amount_cents: number;
  refunded_cents: number | null;
}): number {
  if (linha.status !== "PAID" && linha.status !== "PARTIALLY_REFUNDED") return 0;
  return Math.max(0, linha.amount_cents - (linha.refunded_cents ?? 0));
}
