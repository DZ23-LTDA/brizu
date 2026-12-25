/**
 * "Adicionar ao calendário" (F27-3): o mesmo compromisso como arquivo .ics
 * (RFC 5545) e como link do Google Agenda. Os instantes vão em UTC, que todo
 * calendário converte certo; o fuso da loja vai junto para a exibição.
 */

export type Compromisso = {
  /** identificador estável: importar duas vezes não duplica */
  id: string;
  titulo: string;
  inicio: Date;
  fim: Date;
  /** vazio quando a loja não tem endereço cadastrado */
  local: string;
  detalhes: string;
  /** fuso IANA da loja */
  fuso: string;
  /** ainda pode cair (ex.: pendente): vai ao calendário como STATUS:TENTATIVE */
  provisorio?: boolean;
};

/** AAAAMMDDTHHMMSSZ */
function instante(d: Date): string {
  return d.toISOString().replace(/[-:]|\.\d{3}/g, "");
}

/** Texto do cadastro não abre linha nem leva caractere de controle para o arquivo. */
function escapar(texto: string): string {
  return texto
    .replace(/\\/g, "\\\\")
    .replace(/\r\n?|\n/g, "\\n")
    .replace(/\p{Cc}/gu, " ")
    .replace(/[;,]/g, "\\$&");
}

/** Linha de no máximo 75 octetos; a continuação começa com um espaço. */
function dobrar(linha: string): string {
  const octetos = new TextEncoder();
  const partes = [""];
  let usado = 0;
  // por caractere inteiro: um acento ou emoji nunca é cortado no meio
  for (const caractere of linha) {
    const tamanho = octetos.encode(caractere).length;
    if (usado + tamanho > 75) {
      partes.push(" ");
      usado = 1;
    }
    partes[partes.length - 1] += caractere;
    usado += tamanho;
  }
  return partes.join("\r\n");
}

export function arquivoIcs(c: Compromisso, agora: Date): string {
  const linhas = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//Brizu//Agendamento//PT-BR",
    "CALSCALE:GREGORIAN",
    "METHOD:PUBLISH",
    `X-WR-TIMEZONE:${c.fuso}`,
    "BEGIN:VEVENT",
    `UID:${c.id}@brizu`,
    `DTSTAMP:${instante(agora)}`,
    `DTSTART:${instante(c.inicio)}`,
    `DTEND:${instante(c.fim)}`,
    `SUMMARY:${escapar(c.titulo)}`,
    ...(c.provisorio ? ["STATUS:TENTATIVE"] : []),
    ...(c.local ? [`LOCATION:${escapar(c.local)}`] : []),
    `DESCRIPTION:${escapar(c.detalhes)}`,
    "END:VEVENT",
    "END:VCALENDAR",
  ];
  return linhas.map(dobrar).join("\r\n") + "\r\n";
}

/** Endereço do arquivo para um link com `download`, sem servidor. */
export function enderecoDoIcs(c: Compromisso, agora: Date): string {
  return `data:text/calendar;charset=utf-8,${encodeURIComponent(arquivoIcs(c, agora))}`;
}

export function linkDoGoogleAgenda(c: Compromisso): string {
  const parametros = new URLSearchParams({
    action: "TEMPLATE",
    text: c.titulo,
    dates: `${instante(c.inicio)}/${instante(c.fim)}`,
    ctz: c.fuso,
    details: c.detalhes,
    ...(c.local ? { location: c.local } : {}),
  });
  return `https://calendar.google.com/calendar/render?${parametros}`;
}
