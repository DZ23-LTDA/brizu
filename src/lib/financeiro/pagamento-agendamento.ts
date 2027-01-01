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
  | "termos_pendentes"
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

function armazenamento(): Storage | null {
  try {
    return typeof window === "undefined" ? null : window.sessionStorage;
  } catch {
    return null;
  }
}

/**
 * Chave opaca (formato UUID, o mesmo que a rota aceita em ?p=) para os desvios à
 * tela de pagamento que não têm id de pagamento da Stripe (pendente, já pago).
 */
export function novaChaveDePagamento(): string {
  const b = new Uint8Array(16);
  crypto.getRandomValues(b);
  b[6] = (b[6]! & 0x0f) | 0x40;
  b[8] = (b[8]! & 0x3f) | 0x80;
  const h = Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

/**
 * Guarda o token do agendamento SÓ pela chave que vai na URL (?p=): id do
 * pagamento da Stripe ou novaChaveDePagamento(). Não existe "último token": uma
 * URL antiga (histórico, aba velha) nunca consulta outro agendamento da aba.
 */
export function guardarToken(token: string, chave: string): void {
  const s = armazenamento();
  if (!s || !chave) return;
  try {
    s.setItem(PREFIXO + chave, token);
  } catch {
    // sessão cheia ou bloqueada: a tela pede para recomeçar pelo link da loja
  }
}

/** Token do agendamento desta URL; sem chave (?p=), nenhum (falha fechada). */
export function lerToken(chave?: string | null): string | null {
  const s = armazenamento();
  if (!s || !chave) return null;
  try {
    return s.getItem(PREFIXO + chave);
  } catch {
    return null;
  }
}

/** Loja do agendamento em pagamento: a tela de pagamento mostra só ela (vitrine isolada, G1). */
export type LojaDoPagamento = { slug: string; nome: string };

const LOJA = `${PREFIXO}loja`;

/**
 * A loja fica PRESA ao agendamento: guardada pelo token dele e, quando há, pelo
 * id do pagamento. Não existe "última loja": a tela só mostra a loja do token
 * que ela mesma está consultando, então outro agendamento aberto nesta aba (de
 * outra loja) nunca troca o nome nem o link de volta. Sem correspondência, a
 * tela sai sem loja nenhuma.
 */
export function guardarLojaDoPagamento(
  loja: LojaDoPagamento,
  token: string,
  pagamentoId?: string,
): void {
  const s = armazenamento();
  if (!s || !token) return;
  try {
    const valor = JSON.stringify({ slug: loja.slug, nome: loja.nome });
    s.setItem(`${LOJA}:t:${token}`, valor);
    if (pagamentoId) s.setItem(`${LOJA}:p:${pagamentoId}`, valor);
  } catch {
    // sem sessão: a tela de pagamento sai sem o nome da loja, nunca com outra
  }
}

/**
 * Loja do pagamento que a tela consulta: pelo id do pagamento (volta da Stripe)
 * e, se essa chave faltar, pelo token em uso (o token já é o desse pagamento:
 * lerToken(p)). Só devolve slug válido de endereço público.
 */
export function lerLojaDoPagamento(chave: {
  pagamentoId?: string | null;
  token?: string | null;
}): LojaDoPagamento | null {
  const s = armazenamento();
  if (!s) return null;
  // cada chave é lida e validada por si: uma entrada corrompida na chave do
  // pagamento não impede a do token (que é deste mesmo pagamento)
  const chaves = [
    chave.pagamentoId ? `${LOJA}:p:${chave.pagamentoId}` : null,
    chave.token ? `${LOJA}:t:${chave.token}` : null,
  ];
  for (const k of chaves) {
    if (!k) continue;
    const loja = lojaValida(s, k);
    if (loja) return loja;
  }
  return null;
}

function lojaValida(s: Storage, chave: string): LojaDoPagamento | null {
  try {
    const bruto = JSON.parse(s.getItem(chave) ?? "null") as unknown;
    if (!bruto || typeof bruto !== "object") return null;
    const { slug, nome } = bruto as Record<string, unknown>;
    if (typeof slug !== "string" || !/^[a-z0-9-]{1,160}$/.test(slug)) return null;
    if (typeof nome !== "string" || !nome.trim()) return null;
    return { slug, nome: nome.trim().slice(0, 120) };
  } catch {
    return null;
  }
}

/**
 * O horário que o cliente acabou de pagar, para o calendário da tela de
 * pagamento confirmado. Fica na sessão do navegador, preso ao pagamento e ao
 * token como a loja (nunca "o último"); sem ele, a tela só não oferece o
 * calendário.
 */
export type CompromissoDoPagamento = {
  id: string;
  titulo: string;
  inicio: string;
  fim: string;
  local: string;
  detalhes: string;
  fuso: string;
};

const COMPROMISSO = `${PREFIXO}compromisso`;

export function guardarCompromissoDoPagamento(
  compromisso: CompromissoDoPagamento,
  token: string,
  pagamentoId?: string,
): void {
  const s = armazenamento();
  if (!s || !token) return;
  try {
    const valor = JSON.stringify(compromisso);
    s.setItem(`${COMPROMISSO}:t:${token}`, valor);
    if (pagamentoId) s.setItem(`${COMPROMISSO}:p:${pagamentoId}`, valor);
  } catch {
    // sem sessão: a tela de pagamento confirmado sai sem o botão de calendário
  }
}

function compromissoValido(s: Storage, chave: string): CompromissoDoPagamento | null {
  try {
    const bruto = JSON.parse(s.getItem(chave) ?? "null") as Record<string, unknown> | null;
    if (!bruto || typeof bruto !== "object") return null;
    const { id, titulo, inicio, fim, local, detalhes, fuso } = bruto;
    if (![id, titulo, inicio, fim, local, detalhes, fuso].every((v) => typeof v === "string")) {
      return null;
    }
    // id e fuso vão crus em linhas do .ics: só formato conhecido (nada de quebra de linha)
    if (!/^[0-9A-Za-z_-]{1,80}$/.test(id as string)) return null;
    if (!/^[A-Za-z_]+(?:\/[A-Za-z0-9_+-]+){0,2}$/.test(fuso as string)) return null;
    const i = new Date(inicio as string);
    const f = new Date(fim as string);
    if (Number.isNaN(i.getTime()) || Number.isNaN(f.getTime()) || f <= i) return null;
    return {
      id: String(id).slice(0, 80),
      titulo: String(titulo).slice(0, 200),
      inicio: i.toISOString(),
      fim: f.toISOString(),
      local: String(local).slice(0, 300),
      detalhes: String(detalhes).slice(0, 400),
      fuso: String(fuso).slice(0, 60),
    };
  } catch {
    return null;
  }
}

export function lerCompromissoDoPagamento(chave: {
  pagamentoId?: string | null;
  token?: string | null;
}): CompromissoDoPagamento | null {
  const s = armazenamento();
  if (!s) return null;
  for (const k of [
    chave.pagamentoId ? `${COMPROMISSO}:p:${chave.pagamentoId}` : null,
    chave.token ? `${COMPROMISSO}:t:${chave.token}` : null,
  ]) {
    if (!k) continue;
    const c = compromissoValido(s, k);
    if (c) return c;
  }
  return null;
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

async function pedir<T>(corpo: {
  token: string;
  acao: "pagar" | "consultar" | "comprovante";
}): Promise<T> {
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

/** O comprovante (cru, como o banco devolve) de quem pagou sem conta; null: não há. Falha lança. */
export async function pedirComprovanteDoConvidado(token: string): Promise<unknown | null> {
  const r = await pedir<{ comprovante: unknown | null }>({ token, acao: "comprovante" });
  return r.comprovante ?? null;
}

/** null = não deu para saber (falha): a tela não promete pagamento no local. */
export async function previsaoDaCobranca(
  lojaId: string,
  servicoId: string,
  profissionalId: string,
): Promise<PrevisaoDaCobranca | null> {
  try {
    const q = new URLSearchParams({
      loja: lojaId,
      servico: servicoId,
      profissional: profissionalId,
    });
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
    case "termos_pendentes":
    case "taxa_invalida":
      return "Este estabelecimento não está recebendo pagamentos online agora. Fale com o estabelecimento para combinar o pagamento.";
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

/** Uma devolução do pagamento, como o painel a lê. */
export type DevolucaoDoPagamento = {
  status: string;
  origem: string;
  amount_cents: number;
  /** quanto do repasse saiu do estabelecimento; nulo = tudo */
  repasse_cents: number | null;
  repasse_refeito_em: string | null;
  stripe_refund_id: string | null;
};

/**
 * O que a dona precisa saber além do "estornado": o que o Brizu devolveu por fora do app, quanto disso saiu do
 * estabelecimento, e o que saiu por uma devolução que falhou e ainda está com o Brizu (20261124003311).
 */
export function repasseDasDevolucoes(devolucoes: DevolucaoDoPagamento[]) {
  const r = { peloBrizu: 0, saiuDoEstabelecimento: 0, aRefazer: 0 };
  for (const d of devolucoes) {
    const repasse = d.repasse_cents ?? d.amount_cents;
    if (d.status === "SUCCEEDED" && d.origem === "painel") {
      r.peloBrizu += d.amount_cents;
      r.saiuDoEstabelecimento += repasse;
    }
    if (["FAILED", "CANCELED"].includes(d.status) && d.stripe_refund_id && !d.repasse_refeito_em)
      r.aRefazer += repasse;
  }
  return r;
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
