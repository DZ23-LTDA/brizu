/**
 * "Agendar de novo" (F27-1): o link abre o /agendar já com serviço e
 * profissional escolhidos, parando na data. Os ids da URL são só um pedido: a
 * rota confere os dois contra o que a loja oferece hoje antes de usar.
 */

import { dataValida, somarDias } from "@/lib/shop-clock";

type EscolhaDoLink = { servico: string; profissional: string };

/** Quantos dias a etapa de data oferece, a partir de hoje (o "hoje" é o dia 1). */
export const DIAS_NA_ETAPA_DE_DATA = 14;

/**
 * Lê `?data=AAAA-MM-DD`: o dia que a busca ("Hoje", "Amanhã", "Escolher dia") levou a este
 * agendamento. Só vale um dia de calendário de verdade entre hoje e o último dia que a etapa de
 * data oferece; fora disso (formato errado, passado, além da faixa) é ignorado em silêncio e o
 * agendamento abre como sempre. É só uma sugestão de dia: não escolhe horário nem pula etapa.
 */
export function lerDiaDoLink(busca: string, hojeDaLoja: string): string | null {
  const dia = new URLSearchParams(busca).get("data");
  if (!dia || !/^\d{4}-\d{2}-\d{2}$/.test(dia) || !dataValida(dia)) return null;
  const ultimo = somarDias(hojeDaLoja, DIAS_NA_ETAPA_DE_DATA - 1);
  return dia >= hojeDaLoja && dia <= ultimo ? dia : null;
}

/** /agendar/<loja>, com `?data=` só quando o dia cabe na etapa de data (senão, sem parâmetro). */
export function enderecoDeAgendarComDia(slug: string, dia: string, hojeDaLoja: string): string {
  const base = `/agendar/${encodeURIComponent(slug)}`;
  const aceito = lerDiaDoLink(`data=${encodeURIComponent(dia)}`, hojeDaLoja);
  return aceito ? `${base}?data=${aceito}` : base;
}

/**
 * Lê `?servico=&profissional=`. Null = o endereço não pede nada. Pedido pela
 * metade volta com o campo vazio: a rota o descarta e começa do zero.
 */
export function lerEscolhaDoLink(busca: string): EscolhaDoLink | null {
  const parametros = new URLSearchParams(busca);
  const servico = parametros.get("servico");
  const profissional = parametros.get("profissional");
  if (servico === null && profissional === null) return null;
  return { servico: servico ?? "", profissional: profissional ?? "" };
}

/** Convite de retorno (3484): o endereço leva só um código, porque o link pode ser visto por outra pessoa. */
export function enderecoDoRetorno(origem: string, slug: string, codigo: string): string {
  const parametros = new URLSearchParams({ retorno: codigo, via: "whatsapp" });
  return `${origem.replace(/\/+$/, "")}/agendar/${encodeURIComponent(slug)}?${parametros}`;
}

/** O código do convite, ou null quando o endereço não traz um no formato certo. */
export function lerRetornoDoLink(busca: string): string | null {
  const codigo = new URLSearchParams(busca).get("retorno");
  return codigo && /^[0-9a-f]{32}$/.test(codigo) ? codigo : null;
}

/** Endereço pronto, ou null quando falta a loja, o serviço ou o profissional. */
export function linkDeAgendarDeNovo(entrada: {
  /** origem do site (https://…); vazio = caminho relativo, para links no próprio app */
  origem: string;
  slug: string | null | undefined;
  servicoId: string | null | undefined;
  profissionalId: string | null | undefined;
  /** link que segue por WhatsApp: a tela final oferece voltar para lá */
  via?: "whatsapp";
}): string | null {
  const { slug, servicoId, profissionalId, via } = entrada;
  if (!slug || !servicoId || !profissionalId) return null;
  const parametros = new URLSearchParams({ servico: servicoId, profissional: profissionalId });
  if (via) parametros.set("via", via);
  return `${entrada.origem.replace(/\/+$/, "")}/agendar/${encodeURIComponent(slug)}?${parametros}`;
}

/**
 * Linha das mensagens de confirmação e de lembrete, todas por WhatsApp (por
 * isso o `via`); null sem origem ou sem dados.
 */
export function linhaDeAgendarDeNovo(entrada: {
  origem: string | null;
  slug: string | null | undefined;
  servicoId: string | null | undefined;
  profissionalId: string | null | undefined;
}): string | null {
  if (!entrada.origem) return null;
  const link = linkDeAgendarDeNovo({ ...entrada, origem: entrada.origem, via: "whatsapp" });
  return link ? `Para marcar o mesmo de novo depois: ${link}` : null;
}
