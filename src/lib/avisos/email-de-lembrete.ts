/**
 * Texto do e-mail de lembrete de agendamento (R62, F2 da 3275). SÓ operacional: nenhuma oferta, nenhum
 * convite, nada além do horário e de como mudar ou parar de receber. É uma função de texto pura: trocar a
 * redação não mexe em envio, em preferência nem em rota. O nome do estabelecimento, do serviço e da
 * pessoa vêm de cadastro livre: tudo que entra no HTML passa por `esc`, e nada com quebra de linha chega
 * ao assunto.
 */

import { fusoValido } from "@/lib/comum/datetime";
import { avisoDoFuso } from "@/lib/loja/fuso-da-loja";

export type TipoDeLembrete = "reminder_24h" | "reminder_2h";

export type DadosDoLembrete = {
  tipo: TipoDeLembrete;
  estabelecimento: string;
  servico: string;
  profissional?: string | null;
  /** início do atendimento (ISO) */
  inicio: string;
  /** fuso do estabelecimento; fora do padrão cai em São Paulo */
  fuso: string;
  endereco?: string | null;
  telefone?: string | null;
  /** nome de quem RECEBE, informado por ela (brizu_aviso_do_atendimento); só o primeiro nome vai */
  nome?: string | null;
  /** o "agora" do envio: decide se o horário é amanhã (a regra que depende da hora recebe o relógio) */
  agora: Date;
  linkSair: string;
  /** onde ver, remarcar ou cancelar; sem link disponível a frase fala só do estabelecimento */
  linkGerir?: string | null;
  /** R61: o primeiro nome de quem vai ser atendido, quando não é o dono da ficha (atendidoNoAviso) */
  atendido?: string | null;
};

export type EmailMontado = { subject: string; html: string; text: string };

/** Escapa o que vai para dentro do HTML. */
export function esc(texto: string): string {
  return texto
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/** Texto de uma linha só: sem quebra de linha nem caractere de controle (vale para assunto e cabeçalho). */
export function umaLinha(texto: string): string {
  let saida = "";
  for (const caractere of texto) {
    const codigo = caractere.codePointAt(0) ?? 0;
    const controle =
      codigo < 32 ||
      codigo === 127 ||
      codigo === 0x2028 ||
      codigo === 0x2029 ||
      // controles de direção: inverteriam ou esconderiam a ordem do assunto e dos rótulos
      codigo === 0x061c ||
      codigo === 0x200e ||
      codigo === 0x200f ||
      (codigo >= 0x202a && codigo <= 0x202e) ||
      (codigo >= 0x2066 && codigo <= 0x2069);
    saida += controle ? " " : caractere;
  }
  return saida.replace(/\s+/g, " ").trim();
}

/**
 * Texto de terceiros não vira link: o leitor de e-mail transforma "site.com", "http://…" e endereço de e-mail
 * em link sozinho. Um caractere invisível de largura zero depois do ponto e nas barras/arroba impede.
 */
export function semLink(texto: string): string {
  return texto
    .replace(/:\/\//g, ":\u200b//")
    .replace(/\.(?=[\p{L}\p{N}])/gu, ".\u200b")
    .replace(/@/g, "\u200b@\u200b");
}

/** Texto de cadastro livre: uma linha, curto e sem virar link. */
function doCadastro(texto: string | null | undefined, maximo: number): string {
  return semLink(curto(umaLinha(texto ?? ""), maximo));
}

/** Corta por caractere (nunca no meio de um emoji) para o assunto e o remetente não estourarem. */
export function curto(texto: string, maximo: number): string {
  return Array.from(texto).slice(0, maximo).join("").trim();
}

function partes(
  data: Date,
  fuso: string,
  opcoes: Intl.DateTimeFormatOptions,
): Record<string, string> {
  const saida: Record<string, string> = {};
  for (const p of new Intl.DateTimeFormat("pt-BR", { timeZone: fuso, ...opcoes }).formatToParts(
    data,
  )) {
    saida[p.type] = p.value;
  }
  return saida;
}

function diaCivil(data: Date, fuso: string): string {
  const p = partes(data, fuso, { year: "numeric", month: "2-digit", day: "2-digit" });
  return `${p.year}-${p.month}-${p.day}`;
}

function primeiroNome(nome: string | null | undefined): string | null {
  const primeiro = umaLinha(nome ?? "").split(" ")[0] ?? "";
  return primeiro === "" ? null : primeiro;
}

export type Quando = {
  hora: string;
  dia: string;
  completo: string;
  amanha: boolean;
  /** " (horário de Manaus)", ou vazio na loja que segue o relógio de Brasília */
  aviso: string;
};

/** O mesmo "quando" do e-mail, para o aviso no aparelho (fuso fora do padrão cai em São Paulo). */
export function quandoDoHorario(inicio: string, agora: Date, fuso: string): Quando {
  return calcularQuando(new Date(inicio), agora, fusoValido(fuso));
}

function calcularQuando(inicio: Date, agora: Date, fuso: string): Quando {
  const h = partes(inicio, fuso, { hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
  const d = partes(inicio, fuso, { weekday: "long", day: "2-digit", month: "2-digit" });
  const hora = `${h.hour}:${h.minute}`;
  const aviso = avisoDoFuso(inicio, fuso);
  const amanhaDe = new Date(agora.getTime() + 24 * 3600 * 1000);
  return {
    hora,
    dia: `${d.day}/${d.month}`,
    completo: `${d.weekday}, ${d.day}/${d.month} às ${hora}${aviso}`,
    aviso,
    amanha:
      diaCivil(inicio, fuso) === diaCivil(amanhaDe, fuso) &&
      diaCivil(inicio, fuso) !== diaCivil(agora, fuso),
  };
}

export function montarEmailDeLembrete(d: DadosDoLembrete): EmailMontado {
  const loja = doCadastro(d.estabelecimento, 60);
  const servico = doCadastro(d.servico, 80);
  const profissional = doCadastro(d.profissional, 80);
  const endereco = doCadastro(d.endereco, 160);
  const telefone = doCadastro(d.telefone, 30);
  const fuso = fusoValido(d.fuso);
  const q = calcularQuando(new Date(d.inicio), d.agora, fuso);

  // o assunto aparece na tela bloqueada: nunca traz o serviço (pode ser íntimo). O primeiro
  // nome de quem vai ser atendido entra: dois horários no mesmo dia não ficam iguais
  const atendido = doCadastro(d.atendido, 20);
  const deQuem = atendido ? `o horário de ${atendido}` : "seu horário";
  const subject =
    d.tipo === "reminder_2h"
      ? `Daqui a pouco: ${deQuem} às ${q.hora} em ${loja}`
      : q.amanha
        ? `Lembrete: ${deQuem} amanhã às ${q.hora} em ${loja}`
        : `Lembrete: ${deQuem} em ${q.dia} às ${q.hora} em ${loja}`;

  const nome = primeiroNome(d.nome);
  const abertura = nome ? `Olá, ${semLink(curto(nome, 40))}.` : "Olá.";
  const linhas: Array<[string, string]> = [
    ...(atendido ? ([["Para", atendido]] as Array<[string, string]>) : []),
    ["Estabelecimento", loja],
    ["Serviço", servico],
  ];
  if (profissional) linhas.push(["Profissional", profissional]);
  linhas.push(["Quando", q.completo]);
  if (endereco) linhas.push(["Onde", endereco]);

  const comTelefone = telefone ? `, pelo telefone ${telefone}` : "";
  const mudar = d.linkGerir
    ? `Precisa mudar ou cancelar? Veja o seu horário: ${d.linkGerir} ou fale com o estabelecimento${comTelefone}.`
    : `Precisa mudar ou cancelar? Fale com o estabelecimento${comTelefone}.`;
  const semResposta = telefone
    ? "Este endereço não recebe respostas. Para falar com o estabelecimento, use o telefone acima."
    : "Este endereço não recebe respostas.";
  const motivo = `Você recebe este e-mail porque tem um horário marcado em ${loja}.`;
  const sair = `Não quer mais lembretes por e-mail? ${d.linkSair}`;

  const text = [
    abertura,
    `Este é um lembrete d${atendido ? `o horário de ${atendido}` : "o seu horário"}.`,
    "",
    ...linhas.map(([rotulo, valor]) => `${rotulo}: ${valor}`),
    "",
    mudar,
    "",
    motivo,
    sair,
    semResposta,
    "",
  ].join("\n");

  const linhasHtml = linhas
    .map(
      ([rotulo, valor]) =>
        `<tr><td style="padding:2px 12px 2px 0;color:#5b5666">${esc(rotulo)}</td><td style="padding:2px 0"><strong>${esc(valor)}</strong></td></tr>`,
    )
    .join("");
  const mudarHtml = d.linkGerir
    ? `Precisa mudar ou cancelar? <a href="${esc(d.linkGerir)}">Veja o seu horário</a> ou fale com o estabelecimento${esc(comTelefone)}.`
    : `Precisa mudar ou cancelar? Fale com o estabelecimento${esc(comTelefone)}.`;
  const html = `<!doctype html><html lang="pt-BR"><body style="margin:0;padding:24px;background:#f6f5f8;font-family:system-ui,Arial,sans-serif;color:#1d1b22">
<div style="max-width:480px;margin:0 auto;background:#ffffff;border-radius:12px;padding:24px;line-height:1.5">
<p style="margin:0 0 8px">${esc(abertura)}</p>
<p style="margin:0 0 16px">${esc(`Este é um lembrete d${atendido ? `o horário de ${atendido}` : "o seu horário"}.`)}</p>
<table role="presentation" style="border-collapse:collapse;margin:0 0 16px">${linhasHtml}</table>
<p style="margin:0 0 16px">${mudarHtml}</p>
<p style="margin:0 0 4px;font-size:13px;color:#5b5666">${esc(motivo)}</p>
<p style="margin:0 0 4px;font-size:13px;color:#5b5666">Não quer mais lembretes por e-mail? <a href="${esc(d.linkSair)}">Parar de receber</a>.</p>
<p style="margin:0;font-size:13px;color:#5b5666">${esc(semResposta)}</p>
</div></body></html>`;

  return { subject, html, text };
}
