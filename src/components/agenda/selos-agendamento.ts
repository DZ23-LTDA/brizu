/**
 * Selos do cartão da agenda, só com dado real do cliente (nada inventado):
 *  - observação: a ficha tem observação da equipe (o texto fica só no detalhe,
 *    porque pode ser dado de saúde e a grade fica à vista no balcão);
 *  - aniversário no dia do atendimento, ou até 6 dias antes/depois ("semana");
 *  - cliente frequente: o MESMO critério do segmento "frequente" da view
 *    client_intelligence: 5+ atendimentos concluídos E o último concluído há até
 *    45 dias (a data vem embutida na consulta da grade, "ultima_visita");
 *  - clube: só se o plano da loja inclui o clube de assinatura
 *    (entitlements "clube_assinatura") E o cliente tem assinatura ativa NESTA
 *    loja (função brizu_clientes_com_clube, que serve a toda a equipe sem abrir
 *    a RLS de subscriptions).
 */
export const VISITAS_FREQUENTE = 5;
const DIAS_FREQUENTE = 45;

export type ClienteDoCartao = {
  /** observação da equipe na ficha (brizu_observacoes_da_ficha) */
  observacao?: { texto: string } | null;
  birthday?: string | null;
  total_completed?: number | null;
  /** clube ativo nesta loja (brizu_clientes_com_clube) */
  com_clube?: boolean;
  /** último atendimento concluído (0 ou 1 item) */
  ultima_visita?: Array<{
    starts_at: string;
    status?: string | null;
    shop_id?: string | null;
  }> | null;
} | null;

export type Selo = "observacao" | "aniversario_hoje" | "aniversario_semana" | "frequente" | "clube";

export const ROTULO_SELO: Record<Selo, string> = {
  observacao: "Tem observação na ficha",
  aniversario_hoje: "Aniversário hoje",
  aniversario_semana: "Aniversário nesta semana",
  frequente: `Cliente frequente (${VISITAS_FREQUENTE}+ visitas)`,
  clube: "Assinante do clube",
};

const DATA = /^(\d{4})-(\d{2})-(\d{2})/;

/** Distância em dias (0 a 6) entre o aniversário e o dia, no ano mais próximo. */
function distanciaAniversario(nascimento: string, dia: string): number | null {
  const n = DATA.exec(nascimento);
  const d = DATA.exec(dia);
  if (!n || !d) return null;
  const mes = Number(n[2]);
  const diaMes = Number(n[3]);
  if (mes < 1 || mes > 12 || diaMes < 1 || diaMes > 31) return null;
  const alvo = Date.UTC(Number(d[1]), Number(d[2]) - 1, Number(d[3]));
  if (Number.isNaN(alvo)) return null;
  let menor: number | null = null;
  for (const ano of [Number(d[1]) - 1, Number(d[1]), Number(d[1]) + 1]) {
    // 29/02 em ano não bissexto vira 28/02 (o aniversário é comemorado na véspera)
    const ultimoDia = new Date(Date.UTC(ano, mes, 0)).getUTCDate();
    const quando = Date.UTC(ano, mes - 1, Math.min(diaMes, ultimoDia));
    const dist = Math.abs(Math.round((quando - alvo) / 86_400_000));
    if (menor === null || dist < menor) menor = dist;
  }
  return menor;
}

/** `dia` = data do atendimento no relógio da loja (AAAA-MM-DD); `agora` = o
 * instante de referência da regra de frequência (a view usa now()). */
export function selosDoCliente(
  cliente: ClienteDoCartao,
  dia: string,
  clubeLigado: boolean,
  agora: Date = new Date(),
  /** loja da agenda: assinatura e visita de OUTRA loja nunca contam */
  lojaId: string | null = null,
): Selo[] {
  const daLoja = (s: { shop_id?: string | null }) => lojaId === null || s.shop_id === lojaId;
  if (!cliente) return [];
  const selos: Selo[] = [];
  if (cliente.observacao) selos.push("observacao");
  if (cliente.birthday) {
    const dist = distanciaAniversario(cliente.birthday, dia);
    if (dist === 0) selos.push("aniversario_hoje");
    else if (dist !== null && dist <= 6) selos.push("aniversario_semana");
  }
  // confere aqui também: concluída e no passado (não depende só do filtro da consulta)
  const ultima = cliente.ultima_visita?.[0];
  const ultimaMs =
    ultima && ultima.status === "completed" && daLoja(ultima)
      ? new Date(ultima.starts_at).getTime()
      : Number.NaN;
  if (
    (cliente.total_completed ?? 0) >= VISITAS_FREQUENTE &&
    Number.isFinite(ultimaMs) &&
    ultimaMs <= agora.getTime() &&
    ultimaMs > agora.getTime() - DIAS_FREQUENTE * 86_400_000
  ) {
    selos.push("frequente");
  }
  if (clubeLigado && cliente.com_clube === true) selos.push("clube");
  return selos;
}

/** "45 min", "1h", "1h30". */
export function rotuloDuracao(inicio: string, fim: string): string | null {
  const min = Math.round((new Date(fim).getTime() - new Date(inicio).getTime()) / 60_000);
  if (!Number.isFinite(min) || min <= 0) return null;
  if (min < 60) return `${min} min`;
  const h = Math.floor(min / 60);
  const resto = min % 60;
  return resto === 0 ? `${h}h` : `${h}h${String(resto).padStart(2, "0")}`;
}
