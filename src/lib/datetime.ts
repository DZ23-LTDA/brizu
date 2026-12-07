/**
 * Formatação de data/hora para MENSAGEM AO CLIENTE.
 *
 * O servidor roda em UTC. `toLocaleString("pt-BR")` sem `timeZone` formata em
 * UTC e manda o cliente para o horário errado: um atendimento das 14:00 em São
 * Paulo vira "17:00" na mensagem — e, perto da meia-noite, muda o dia também.
 * Já aconteceu no worker de lembretes e estava em mais seis lugares que falam
 * direto com o cliente (push, confirmação e remarcação por WhatsApp).
 *
 * `DEFAULT_TZ` vale para 100% das lojas hoje (`shops.timezone` tem esse default
 * e nenhuma loja divergiu). Onde o fuso da loja já estiver carregado, passe-o:
 * o parâmetro existe justamente para não precisar de consulta extra.
 */
export const DEFAULT_TZ = "America/Sao_Paulo";

/** "27/08/2026 14:30" */
export function formatDateTimeLocal(iso: string | Date, tz: string = DEFAULT_TZ): string {
  return new Date(iso).toLocaleString("pt-BR", {
    dateStyle: "short",
    timeStyle: "short",
    timeZone: tz,
  });
}

/** "14:30" */
export function formatTimeLocal(iso: string | Date, tz: string = DEFAULT_TZ): string {
  return new Date(iso).toLocaleTimeString("pt-BR", {
    hour: "2-digit",
    minute: "2-digit",
    timeZone: tz,
  });
}

/** "27/08/2026" */
export function formatDateLocal(iso: string | Date, tz: string = DEFAULT_TZ): string {
  return new Date(iso).toLocaleDateString("pt-BR", { timeZone: tz });
}

/**
 * Fuso IANA utilizável, ou DEFAULT_TZ. Um `shops.timezone` estranho (dado
 * legado, importação) não pode derrubar a tela de agendamento com RangeError.
 */
export function fusoValido(tz: string | null | undefined): string {
  if (!tz) return DEFAULT_TZ;
  try {
    new Intl.DateTimeFormat("pt-BR", { timeZone: tz });
    return tz;
  } catch {
    return DEFAULT_TZ;
  }
}

/** "27/08/2026 às 14:30", no fuso da loja (resumo e confirmação do agendamento). */
export function formatQuando(iso: string | Date, tz: string = DEFAULT_TZ): string {
  const fuso = fusoValido(tz);
  return `${formatDateLocal(iso, fuso)} às ${formatTimeLocal(iso, fuso)}`;
}

/**
 * O dia de HOJE no calendário do fuso dado, como `Date` ao meio-dia do horário
 * do navegador. Serve só para gerar e rotular dias (getDay, "yyyy-MM-dd"): o
 * meio-dia mantém o mesmo dia de calendário em qualquer fuso do navegador.
 * Sem isso, um navegador em UTC às 23h de São Paulo já começaria pelo dia
 * seguinte da loja (TEC-15).
 */
export function hojeNoFuso(tz: string = DEFAULT_TZ, agora: Date = new Date()): Date {
  // por partes, sem depender do formato que o ICU der a "en-CA"
  const partes = new Intl.DateTimeFormat("en-US", {
    timeZone: fusoValido(tz),
    year: "numeric",
    month: "numeric",
    day: "numeric",
  }).formatToParts(agora);
  const valor = (tipo: string) => Number(partes.find((p) => p.type === tipo)?.value);
  return new Date(valor("year"), valor("month") - 1, valor("day"), 12);
}

/**
 * A data escolhida (dia de calendário, como no assistente) já ficou para trás
 * em relação ao "hoje" da loja ("yyyy-MM-dd")? Usada para invalidar a escolha
 * quando a meia-noite da loja passa com o assistente aberto (TEC-15).
 */
export function diaJaPassou(data: Date, hojeDaLoja: string): boolean {
  const ymd = `${data.getFullYear()}-${String(data.getMonth() + 1).padStart(2, "0")}-${String(
    data.getDate(),
  ).padStart(2, "0")}`;
  return ymd < hojeDaLoja;
}
